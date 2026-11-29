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
