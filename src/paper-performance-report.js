const text = value => typeof value === "string" && value.trim().length > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;

/**
 * Builds an auditable snapshot from the local paper ledger.
 * Marks are caller-supplied; this module has no exchange or network adapter.
 */
export function buildPaperPortfolioReport({
  ledger, marks = {}, markSource = null, marksAsOfMs = null,
  nowMs, maxMarkAgeMs = 30_000, reconciliation = { status: "not_performed" }
} = {}) {
  if (!ledger || typeof ledger.getPortfolio !== "function" ||
      typeof ledger.getAuditEvents !== "function" || typeof ledger.getControlState !== "function") {
    throw new Error("PAPER_REPORT_LEDGER_REQUIRED");
  }
  if (!timestamp(nowMs) || !Number.isSafeInteger(maxMarkAgeMs) || maxMarkAgeMs < 0) {
    throw new Error("PAPER_REPORT_TIMESTAMP_INVALID");
  }
  if (!reconciliation || !["not_performed", "matched", "mismatch", "unavailable"].includes(reconciliation.status)) {
    throw new Error("PAPER_REPORT_RECONCILIATION_STATUS_INVALID");
  }
  const events = ledger.getAuditEvents();
  const quantities = {};
  for (const event of events) {
    if (event.eventType !== "fill") continue;
    const fill = event.payload;
    quantities[fill.instrument] = (quantities[fill.instrument] ?? 0) +
      (fill.side === "buy" ? fill.quantity : -fill.quantity);
  }
  const hasOpenPosition = Object.values(quantities).some(quantity => quantity !== 0);
  // getPortfolio itself enforces a mark for every non-zero position.
  if (hasOpenPosition && (!text(markSource) || !timestamp(marksAsOfMs) ||
      marksAsOfMs > nowMs || nowMs - marksAsOfMs > maxMarkAgeMs)) {
    throw new Error("PAPER_REPORT_FRESH_MARKS_REQUIRED");
  }
  const portfolio = ledger.getPortfolio({ marks });
  const positions = Object.entries(portfolio.positions)
    .filter(([, position]) => position.quantity !== 0)
    .map(([instrument, position]) => Object.freeze({
      instrument, quantity: position.quantity, averageEntryPrice: position.averageEntryPrice,
      markPrice: marks[instrument]
    }));
  const counts = events.reduce((acc, event) => {
    acc[event.eventType] = (acc[event.eventType] ?? 0) + 1;
    return acc;
  }, {});
  return Object.freeze({
    reportType: "PAPER_PORTFOLIO_SNAPSHOT",
    asOfMs: nowMs,
    dataSource: "SQLITE_PAPER_PORTFOLIO_LEDGER",
    marks: positions.length ? Object.freeze({ source: markSource, asOfMs: marksAsOfMs, maxAgeMs: maxMarkAgeMs }) : null,
    reconciliation: Object.freeze({ ...reconciliation }),
    control: Object.freeze(ledger.getControlState()),
    eventCount: events.length,
    eventCounts: Object.freeze(counts),
    positions: Object.freeze(positions),
    realizedPnlUsdt: portfolio.realizedPnlUsdt,
    unrealizedPnlUsdt: portfolio.unrealizedPnlUsdt,
    totalPnlUsdt: portfolio.totalPnlUsdt,
    feesUsdt: portfolio.feesUsdt,
    fundingUsdt: portfolio.fundingUsdt,
    performanceRatios: Object.freeze({
      winRate: null, profitFactor: null, maxDrawdownUsdt: null,
      unavailableReason: "CLOSED_TRADE_AND_EQUITY_SNAPSHOT_HISTORY_NOT_YET_RECONSTRUCTED"
    })
  });
}
