import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";
import { buildPaperPortfolioReport } from "../src/paper-performance-report.js";

const nowMs = 1_800_000_000_000;
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "okx-paper-report-"));
  const ledger = new SqlitePaperPortfolioLedger({ filename: join(dir, "ledger.sqlite") });
  return { ledger, close() { ledger.close(); rmSync(dir, { recursive: true, force: true }); } };
}
test("reports auditable portfolio totals, provenance and explicitly unavailable ratios", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "f1", executionId: "o1", occurredAt: nowMs - 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 2, price: 100, feesUsdt: 0.1, fundingUsdt: 0.02 });
  const report = buildPaperPortfolioReport({
    ledger: ctx.ledger, marks: { "BTC-USDT-SWAP": 105 }, markSource: "TEST_FIXTURE",
    marksAsOfMs: nowMs - 500, nowMs
  });
  assert.equal(report.dataSource, "SQLITE_PAPER_PORTFOLIO_LEDGER");
  assert.equal(report.positions.length, 1);
  assert.equal(report.unrealizedPnlUsdt, 10);
  assert.ok(Math.abs(report.realizedPnlUsdt + 0.12) < 1e-9);
  assert.ok(Math.abs(report.totalPnlUsdt - 9.88) < 1e-9);
  assert.equal(report.eventCounts.fill, 1);
  assert.equal(report.performanceRatios.winRate, null);
  assert.equal(report.reconciliation.status, "not_performed");
  ctx.close();
});
test("requires fresh, sourced marks for open positions", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "f1", executionId: "o1", occurredAt: nowMs - 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, price: 100 });
  assert.throws(() => buildPaperPortfolioReport({ ledger: ctx.ledger, nowMs }), /PAPER_REPORT_FRESH_MARKS_REQUIRED/);
  assert.throws(() => buildPaperPortfolioReport({ ledger: ctx.ledger, marks: { "BTC-USDT-SWAP": 105 },
    markSource: "TEST", marksAsOfMs: nowMs - 31_000, nowMs }), /PAPER_REPORT_FRESH_MARKS_REQUIRED/);
  ctx.close();
});
test("reports flat portfolio without requiring market marks", () => {
  const ctx = setup();
  const report = buildPaperPortfolioReport({ ledger: ctx.ledger, nowMs });
  assert.equal(report.positions.length, 0);
  assert.equal(report.marks, null);
  ctx.close();
});
test("rejects invalid reconciliation states and timestamps", () => {
  const ctx = setup();
  assert.throws(() => buildPaperPortfolioReport({ ledger: ctx.ledger, nowMs, reconciliation: { status: "passed" } }),
    /PAPER_REPORT_RECONCILIATION_STATUS_INVALID/);
  assert.throws(() => buildPaperPortfolioReport({ ledger: ctx.ledger, nowMs: 1.5 }),
    /PAPER_REPORT_TIMESTAMP_INVALID/);
  ctx.close();
});


test("reconstructs FIFO matched lots with entry/exit costs and computes realized ratios", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "entry", executionId: "open", occurredAt: nowMs - 3000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 2, price: 100, feesUsdt: 2, fundingUsdt: 0.2 });
  ctx.ledger.recordFill({ eventId: "exit-win", executionId: "close-a", occurredAt: nowMs - 2000,
    instrument: "BTC-USDT-SWAP", side: "sell", quantity: 1, price: 110, feesUsdt: 1, fundingUsdt: 0.1 });
  ctx.ledger.recordFill({ eventId: "exit-loss", executionId: "close-b", occurredAt: nowMs - 1000,
    instrument: "BTC-USDT-SWAP", side: "sell", quantity: 1, price: 90, feesUsdt: 1, fundingUsdt: 0.1 });
  const report = buildPaperPortfolioReport({ ledger: ctx.ledger, nowMs });
  assert.equal(report.closedLots.length, 2);
  assert.equal(report.closedLots[0].matchingMethod, "FIFO");
  assert.ok(Math.abs(report.closedLots[0].netPnlUsdt - 7.8) < 1e-9);
  assert.ok(Math.abs(report.closedLots[1].netPnlUsdt + 12.2) < 1e-9);
  assert.equal(report.performanceRatios.winRate, 0.5);
  assert.ok(Math.abs(report.performanceRatios.profitFactor - (7.8 / 12.2)) < 1e-9);
  assert.ok(Math.abs(report.performanceRatios.netClosedLotPnlUsdt + 4.4) < 1e-9);
  assert.equal(report.performanceRatios.maxDrawdownUsdt, null);
  ctx.close();
});
test("reconstructs short exposure and handles a reversal into a new long lot", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "short", executionId: "s", occurredAt: nowMs - 3000,
    instrument: "ETH-USDT-SWAP", side: "sell", quantity: 2, price: 100 });
  ctx.ledger.recordFill({ eventId: "reverse", executionId: "r", occurredAt: nowMs - 2000,
    instrument: "ETH-USDT-SWAP", side: "buy", quantity: 3, price: 90 });
  const report = buildPaperPortfolioReport({ ledger: ctx.ledger, marks: { "ETH-USDT-SWAP": 95 },
    markSource: "TEST_FIXTURE", marksAsOfMs: nowMs - 1000, nowMs });
  assert.equal(report.closedLots.length, 1);
  assert.equal(report.closedLots[0].direction, "short");
  assert.equal(report.closedLots[0].quantity, 2);
  assert.equal(report.closedLots[0].grossPnlUsdt, 20);
  assert.equal(report.positions[0].quantity, 1);
  ctx.close();
});
test("rejects malformed fill events during closed-lot reconstruction", async () => {
  const { reconstructPaperClosedLots } = await import("../src/paper-performance-report.js");
  assert.throws(() => reconstructPaperClosedLots([{
    eventType: "fill", occurredAt: nowMs, eventId: "bad",
    payload: { instrument: "BTC-USDT-SWAP", side: "buy", quantity: -1, price: 10, feesUsdt: 0, fundingUsdt: 0 }
  }]), /PAPER_AUDIT_FILL_INVALID/);
});


test("calculates maximum drawdown from timestamped equity snapshots", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "drawdown-fill", executionId: "drawdown-order", occurredAt: nowMs - 3000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, price: 100, feesUsdt: 0, fundingUsdt: 0 });
  ctx.ledger.recordEquitySnapshot({ snapshotId: "equity-1", occurredAt: nowMs - 2000,
    marks: { "BTC-USDT-SWAP": 100 }, markSource: "TEST", marksAsOf: nowMs - 2000, initialEquityUsdt: 1000 });
  ctx.ledger.recordEquitySnapshot({ snapshotId: "equity-2", occurredAt: nowMs - 1000,
    marks: { "BTC-USDT-SWAP": 90 }, markSource: "TEST", marksAsOf: nowMs - 1000, initialEquityUsdt: 1000 });
  const report = buildPaperPortfolioReport({ ledger: ctx.ledger, marks: { "BTC-USDT-SWAP": 90 },
    markSource: "TEST", marksAsOfMs: nowMs - 500, nowMs });
  assert.equal(report.performanceRatios.equitySnapshotCount, 2);
  assert.equal(report.performanceRatios.maxDrawdownUsdt, 10);
  ctx.close();
});
