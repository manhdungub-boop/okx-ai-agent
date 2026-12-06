import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";
import { auditPaperLedgerIntegrity } from "../src/paper-ledger-integrity.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "okx-paper-integrity-"));
  const ledger = new SqlitePaperPortfolioLedger({ filename: join(dir, "ledger.sqlite") });
  return { ledger, close() { ledger.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("passes read-only integrity audit for a valid open paper position", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "open-1", executionId: "order-1", occurredAt: 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 2, contractValue: 1, price: 100, feesUsdt: 0.2, fundingUsdt: -0.1 });
  const before = ctx.ledger.getAuditEvents();
  const report = auditPaperLedgerIntegrity({ ledger: ctx.ledger, marks: { "BTC-USDT-SWAP": 105 } });
  assert.equal(report.status, "passed");
  assert.equal(report.readOnly, true);
  assert.equal(report.eventCount, 1);
  assert.deepEqual(report.failedChecks, []);
  assert.deepEqual(ctx.ledger.getAuditEvents(), before);
  ctx.close();
});

test("detects tampered audit payload through replay and FIFO checks", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "open-1", executionId: "order-1", occurredAt: 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, contractValue: 1, price: 100, feesUsdt: 0.1 });
  ctx.ledger.recordFill({ eventId: "close-1", executionId: "order-2", occurredAt: 2000,
    instrument: "BTC-USDT-SWAP", side: "sell", quantity: 1, contractValue: 1, price: 105, feesUsdt: 0.1 });
  const events = ctx.ledger.getAuditEvents().map(event => ({ ...event, payload: { ...event.payload } }));
  events[0].payload.feesUsdt = 9;
  const ledger = {
    getAuditEvents: () => events,
    getPortfolio: options => ctx.ledger.getPortfolio(options),
    getControlState: () => ctx.ledger.getControlState(),
    getEquitySnapshots: () => ctx.ledger.getEquitySnapshots()
  };
  const report = auditPaperLedgerIntegrity({ ledger });
  assert.equal(report.status, "failed");
  assert.ok(report.failedChecks.includes("fifo_realized_pnl_reconciled"));
  ctx.close();
});

test("detects equity snapshots referencing events that do not exist", () => {
  const ctx = setup();
  const ledger = {
    getAuditEvents: () => [],
    getPortfolio: options => ctx.ledger.getPortfolio(options),
    getControlState: () => ctx.ledger.getControlState(),
    getEquitySnapshots: () => [{ snapshotId: "bad", occurredAt: 1000, portfolioEventCount: 1,
      equityUsdt: 100, marksAsOf: 900, markSource: "TEST", marks: {} }]
  };
  const report = auditPaperLedgerIntegrity({ ledger });
  assert.equal(report.status, "failed");
  assert.ok(report.failedChecks.includes("equity_snapshots_consistent"));
  ctx.close();
});

test("requires a valid ledger contract and nonnegative reconciliation tolerance", () => {
  assert.throws(() => auditPaperLedgerIntegrity({ ledger: {} }), /PAPER_INTEGRITY_LEDGER_REQUIRED/);
  const ctx = setup();
  assert.throws(() => auditPaperLedgerIntegrity({ ledger: ctx.ledger, toleranceUsdt: -1 }),
    /PAPER_INTEGRITY_INPUT_INVALID/);
  ctx.close();
});


test("detects snapshot claiming events that occurred after its capture time", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "late-event", executionId: "late-order", occurredAt: 2000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, contractValue: 1, price: 100, feesUsdt: 0 });
  const ledger = {
    getAuditEvents: () => ctx.ledger.getAuditEvents(),
    getPortfolio: options => ctx.ledger.getPortfolio(options),
    getControlState: () => ctx.ledger.getControlState(),
    getEquitySnapshots: () => [{ snapshotId: "snapshot-before-event", occurredAt: 1500,
      portfolioEventCount: 1, equityUsdt: 1000, marksAsOf: 1400, markSource: "TEST", marks: {} }]
  };
  const report = auditPaperLedgerIntegrity({ ledger, marks: { "BTC-USDT-SWAP": 100 } });
  assert.equal(report.status, "failed");
  assert.ok(report.failedChecks.includes("snapshot_event_prefix_temporally_consistent"));
  ctx.close();
});

test("rejects fill events without a stable execution identifier", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "fill-1", executionId: "order-1", occurredAt: 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, contractValue: 1, price: 100, feesUsdt: 0 });
  const events = ctx.ledger.getAuditEvents().map(event => ({ ...event }));
  events[0].executionId = null;
  const ledger = {
    getAuditEvents: () => events,
    getPortfolio: options => ctx.ledger.getPortfolio(options),
    getControlState: () => ctx.ledger.getControlState(),
    getEquitySnapshots: () => []
  };
  const report = auditPaperLedgerIntegrity({ ledger, marks: { "BTC-USDT-SWAP": 100 } });
  assert.ok(report.failedChecks.includes("event_stream_valid"));
  ctx.close();
});
