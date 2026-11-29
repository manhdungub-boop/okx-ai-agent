import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";
import { evaluatePaperRiskStops, summarizePaperPerformance } from "../src/paper-risk-monitor.js";

const nowMs = 1_800_000_000_000;
const metrics = { dailyRealizedLossUsdt: 0.2, weeklyRealizedLossUsdt: 0.4, strategyDrawdownUsdt: 0.5 };
const limits = { maxDailyLossUsdt: 0.5, maxWeeklyLossUsdt: 1, maxDrawdownUsdt: 2 };
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "okx-paper-risk-"));
  const ledger = new SqlitePaperPortfolioLedger({ filename: join(dir, "ledger.sqlite") });
  return { ledger, close() { ledger.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("does not halt while all risk metrics remain below limits", () => {
  const ctx = setup();
  const result = evaluatePaperRiskStops({ ledger: ctx.ledger, metrics, limits, nowMs });
  assert.equal(result.halted, false);
  assert.equal(ctx.ledger.getControlState().halted, false);
  ctx.close();
});

test("persists paper kill switch when daily, weekly or drawdown ceiling is reached", () => {
  const ctx = setup();
  const result = evaluatePaperRiskStops({
    ledger: ctx.ledger,
    metrics: { dailyRealizedLossUsdt: 0.5, weeklyRealizedLossUsdt: 1.2, strategyDrawdownUsdt: 2 },
    limits, nowMs
  });
  assert.deepEqual(result.breached, ["DAILY_LOSS_LIMIT", "WEEKLY_LOSS_LIMIT", "MAX_DRAWDOWN_LIMIT"]);
  assert.equal(result.newlyHalted, true);
  assert.equal(ctx.ledger.getControlState().halted, true);
  assert.equal(evaluatePaperRiskStops({ ledger: ctx.ledger, metrics, limits, nowMs: nowMs + 1 }).newlyHalted, false);
  ctx.close();
});

test("fails closed on missing metrics, invalid limits or timestamp", () => {
  const ctx = setup();
  assert.throws(() => evaluatePaperRiskStops({ ledger: ctx.ledger, limits, nowMs }), /PAPER_RISK_METRICS_REQUIRED/);
  assert.throws(() => evaluatePaperRiskStops({ ledger: ctx.ledger, metrics, limits: { ...limits, maxDailyLossUsdt: 0 }, nowMs }), /PAPER_RISK_LIMITS_INVALID/);
  assert.throws(() => evaluatePaperRiskStops({ ledger: ctx.ledger, metrics, limits, nowMs: 1.2 }), /PAPER_RISK_TIMESTAMP_INVALID/);
  ctx.close();
});

test("summarizes win rate, profit factor, net PnL and peak-to-trough drawdown", () => {
  const result = summarizePaperPerformance({
    closedTradePnl: [2, -1, 3, -2],
    equityCurve: [100, 102, 99, 103, 98]
  });
  assert.equal(result.closedTrades, 4);
  assert.equal(result.winRate, 0.5);
  assert.equal(result.grossProfitUsdt, 5);
  assert.equal(result.grossLossUsdt, 3);
  assert.equal(result.profitFactor, 5 / 3);
  assert.equal(result.netClosedTradePnlUsdt, 2);
  assert.equal(result.maxDrawdownUsdt, 5);
});

test("does not invent win rate or drawdown without supplied observations", () => {
  const result = summarizePaperPerformance();
  assert.equal(result.winRate, null);
  assert.equal(result.maxDrawdownUsdt, null);
  assert.equal(result.closedTrades, 0);
});

test("rejects malformed trade and equity observations", () => {
  assert.throws(() => summarizePaperPerformance({ closedTradePnl: [1, NaN] }), /PAPER_CLOSED_TRADE_DATA_INVALID/);
  assert.throws(() => summarizePaperPerformance({ equityCurve: [100, -1] }), /PAPER_EQUITY_CURVE_INVALID/);
});

test("uses only fresh read-only strategy-ledger metrics before applying stops", async () => {
  const { evaluatePaperRiskFromProvider } = await import("../src/paper-risk-monitor.js");
  const ctx = setup();
  const fresh = { ...metrics, source: "SQLITE_STRATEGY_LEDGER", readOnly: true, equitySnapshotAt: nowMs - 1000 };
  const result = await evaluatePaperRiskFromProvider({
    ledger: ctx.ledger, getMetrics: async () => fresh, limits, nowMs
  });
  assert.equal(result.halted, false);
  await assert.rejects(() => evaluatePaperRiskFromProvider({
    ledger: ctx.ledger, getMetrics: async () => ({ ...fresh, equitySnapshotAt: nowMs - 31_000 }),
    limits, nowMs
  }), /PAPER_RISK_EQUITY_SNAPSHOT_STALE/);
  await assert.rejects(() => evaluatePaperRiskFromProvider({
    ledger: ctx.ledger, getMetrics: async () => ({ ...fresh, readOnly: false }),
    limits, nowMs
  }), /PAPER_RISK_METRICS_UNTRUSTED/);
  ctx.close();
});
