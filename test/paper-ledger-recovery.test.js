import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";
import { buildPaperRecoveryReport } from "../src/paper-ledger-recovery.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "okx-paper-recovery-"));
  const filename = join(dir, "ledger.sqlite");
  let ledger = new SqlitePaperPortfolioLedger({ filename });
  return {
    filename,
    get ledger() { return ledger; },
    reopen() { ledger.close(); ledger = new SqlitePaperPortfolioLedger({ filename }); return ledger; },
    close() { ledger.close(); rmSync(dir, { recursive: true, force: true }); }
  };
}

test("recovery assessment passes after SQLite close and reopen without changing the event stream", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "open-1", executionId: "order-1", occurredAt: 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, contractValue: 1, price: 100, feesUsdt: 0.1 });
  ctx.ledger.recordEquitySnapshot({ snapshotId: "equity-1", occurredAt: 2000,
    marks: { "BTC-USDT-SWAP": 105 }, markSource: "TEST_MARKS", marksAsOf: 1990,
    initialEquityUsdt: 1000 });
  const before = ctx.ledger.getAuditEvents();
  ctx.reopen();
  const report = buildPaperRecoveryReport({ ledger: ctx.ledger,
    marks: { "BTC-USDT-SWAP": 105 }, nowMs: 2100, maxSnapshotAgeMs: 5000 });
  assert.equal(report.status, "ready");
  assert.equal(report.readOnly, true);
  assert.equal(report.eventCount, 1);
  assert.equal(report.replay.available, true);
  assert.deepEqual(ctx.ledger.getAuditEvents(), before);
  ctx.close();
});

test("flags an equity snapshot that trails the event stream after restart", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "open-1", executionId: "order-1", occurredAt: 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, contractValue: 1, price: 100, feesUsdt: 0.1 });
  ctx.ledger.recordEquitySnapshot({ snapshotId: "equity-1", occurredAt: 1100,
    marks: { "BTC-USDT-SWAP": 100 }, markSource: "TEST_MARKS", marksAsOf: 1090,
    initialEquityUsdt: 1000 });
  ctx.ledger.recordFill({ eventId: "close-1", executionId: "order-2", occurredAt: 1200,
    instrument: "BTC-USDT-SWAP", side: "sell", quantity: 1, contractValue: 1, price: 101, feesUsdt: 0.1 });
  ctx.reopen();
  const report = buildPaperRecoveryReport({ ledger: ctx.ledger, nowMs: 1300 });
  assert.equal(report.status, "attention_required");
  assert.ok(report.diagnostics.some(item => item.code === "EQUITY_SNAPSHOT_BEHIND_EVENT_STREAM"));
  assert.equal(report.integrity.status, "passed");
  ctx.close();
});

test("blocks recovery when open-position marks are unavailable", () => {
  const ctx = setup();
  ctx.ledger.recordFill({ eventId: "open-1", executionId: "order-1", occurredAt: 1000,
    instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, contractValue: 1, price: 100, feesUsdt: 0.1 });
  const report = buildPaperRecoveryReport({ ledger: ctx.ledger, nowMs: 1100 });
  assert.equal(report.status, "blocked");
  assert.equal(report.replay.available, false);
  assert.ok(report.diagnostics.some(item => item.code === "PORTFOLIO_REPLAY_UNAVAILABLE"));
  ctx.close();
});

test("flags missing equity history as attention required but does not halt paper ledger", () => {
  const ctx = setup();
  const report = buildPaperRecoveryReport({ ledger: ctx.ledger, nowMs: 1000 });
  assert.equal(report.status, "attention_required");
  assert.equal(report.control.halted, false);
  assert.ok(report.diagnostics.some(item => item.code === "EQUITY_SNAPSHOT_HISTORY_MISSING"));
  ctx.close();
});

test("validates recovery inputs and ledger contract", () => {
  assert.throws(() => buildPaperRecoveryReport({ ledger: {} }), /PAPER_RECOVERY_LEDGER_REQUIRED/);
  const ctx = setup();
  assert.throws(() => buildPaperRecoveryReport({ ledger: ctx.ledger, nowMs: -1 }),
    /PAPER_RECOVERY_INPUT_INVALID/);
  ctx.close();
});
