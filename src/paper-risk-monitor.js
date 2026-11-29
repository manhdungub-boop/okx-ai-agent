const finiteNonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const positiveInteger = value => Number.isSafeInteger(value) && value >= 0;

function validateMetrics(metrics) {
  if (!metrics || typeof metrics !== "object") throw new Error("PAPER_RISK_METRICS_REQUIRED");
  for (const key of ["dailyRealizedLossUsdt", "weeklyRealizedLossUsdt", "strategyDrawdownUsdt"]) {
    if (!finiteNonNegative(metrics[key])) throw new Error("PAPER_RISK_METRICS_INVALID:" + key);
  }
  return metrics;
}
function validateLimits(limits) {
  if (!limits || typeof limits !== "object") throw new Error("PAPER_RISK_LIMITS_REQUIRED");
  for (const key of ["maxDailyLossUsdt", "maxWeeklyLossUsdt", "maxDrawdownUsdt"]) {
    if (!finiteNonNegative(limits[key]) || limits[key] === 0) throw new Error("PAPER_RISK_LIMITS_INVALID:" + key);
  }
  return limits;
}

/**
 * Evaluates caller-supplied, trusted paper risk metrics and persists a paper-only
 * halt when any configured loss/drawdown ceiling is reached. Never talks to OKX.
 */
export function evaluatePaperRiskStops({ ledger, metrics, limits, nowMs } = {}) {
  if (!ledger || typeof ledger.getControlState !== "function" || typeof ledger.halt !== "function") {
    throw new Error("PAPER_LEDGER_REQUIRED");
  }
  if (!positiveInteger(nowMs)) throw new Error("PAPER_RISK_TIMESTAMP_INVALID");
  validateMetrics(metrics);
  validateLimits(limits);

  const control = ledger.getControlState();
  if (control.halted) {
    return Object.freeze({ halted: true, newlyHalted: false, reason: control.haltReason, breached: [] });
  }
  const breached = [];
  if (metrics.dailyRealizedLossUsdt >= limits.maxDailyLossUsdt) breached.push("DAILY_LOSS_LIMIT");
  if (metrics.weeklyRealizedLossUsdt >= limits.maxWeeklyLossUsdt) breached.push("WEEKLY_LOSS_LIMIT");
  if (metrics.strategyDrawdownUsdt >= limits.maxDrawdownUsdt) breached.push("MAX_DRAWDOWN_LIMIT");
  if (breached.length === 0) return Object.freeze({ halted: false, newlyHalted: false, reason: null, breached });

  const reason = "PAPER_RISK_STOP:" + breached.join(",");
  const eventId = "paper-risk-stop:" + nowMs + ":" + breached.join("+");
  const persisted = ledger.halt({ eventId, occurredAt: nowMs, reason });
  return Object.freeze({ halted: true, newlyHalted: persisted.appended, reason, breached: Object.freeze(breached) });
}

/** Produces transparent performance ratios from explicitly supplied closed-trade outcomes. */
export function summarizePaperPerformance({ closedTradePnl = [], equityCurve = [] } = {}) {
  if (!Array.isArray(closedTradePnl) || closedTradePnl.some(value => typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error("PAPER_CLOSED_TRADE_DATA_INVALID");
  }
  if (!Array.isArray(equityCurve) || equityCurve.some(value => typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
    throw new Error("PAPER_EQUITY_CURVE_INVALID");
  }
  const wins = closedTradePnl.filter(value => value > 0);
  const losses = closedTradePnl.filter(value => value < 0);
  const grossProfitUsdt = wins.reduce((sum, value) => sum + value, 0);
  const grossLossUsdt = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  let peak = -Infinity;
  let maxDrawdownUsdt = 0;
  for (const equity of equityCurve) {
    peak = Math.max(peak, equity);
    maxDrawdownUsdt = Math.max(maxDrawdownUsdt, peak - equity);
  }
  const count = closedTradePnl.length;
  return Object.freeze({
    closedTrades: count,
    winRate: count ? wins.length / count : null,
    grossProfitUsdt,
    grossLossUsdt,
    profitFactor: grossLossUsdt > 0 ? grossProfitUsdt / grossLossUsdt : grossProfitUsdt > 0 ? null : null,
    netClosedTradePnlUsdt: closedTradePnl.reduce((sum, value) => sum + value, 0),
    maxDrawdownUsdt: equityCurve.length ? maxDrawdownUsdt : null,
    source: "CALLER_SUPPLIED_PAPER_CLOSED_TRADES_AND_EQUITY_CURVE"
  });
}

/**
 * Reads risk metrics from the trusted, read-only strategy-ledger provider.
 * Freshness is checked again at the consumer boundary before any paper halt.
 */
export async function evaluatePaperRiskFromProvider({ ledger, getMetrics, limits, nowMs, maxSnapshotAgeMs = 30_000 } = {}) {
  if (typeof getMetrics !== "function") throw new Error("PAPER_RISK_METRICS_PROVIDER_REQUIRED");
  if (!positiveInteger(nowMs) || !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 0) {
    throw new Error("PAPER_RISK_TIMESTAMP_INVALID");
  }
  const metrics = await getMetrics();
  validateMetrics(metrics);
  if (metrics.source !== "SQLITE_STRATEGY_LEDGER" || metrics.readOnly !== true) {
    throw new Error("PAPER_RISK_METRICS_UNTRUSTED");
  }
  if (!positiveInteger(metrics.equitySnapshotAt) || metrics.equitySnapshotAt > nowMs ||
      nowMs - metrics.equitySnapshotAt > maxSnapshotAgeMs) {
    throw new Error("PAPER_RISK_EQUITY_SNAPSHOT_STALE");
  }
  return evaluatePaperRiskStops({ ledger, metrics, limits, nowMs });
}
