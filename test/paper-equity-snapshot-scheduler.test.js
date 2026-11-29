import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";
import { capturePaperEquitySnapshot } from "../src/paper-equity-snapshot-scheduler.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "okx-paper-scheduler-"));
  const ledger = new SqlitePaperPortfolioLedger({ filename: join(dir, "ledger.sqlite") });
  return { dir, ledger, close() { ledger.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const base = {
  nowMs: 100_000, intervalMs: 60_000, marks: {},
  markSource: "OFFLINE_TEST_FIXTURE", marksAsOfMs: 99_990,
  initialEquityUsdt: 1000
};

test("captures first snapshot and returns deterministic next due time", () => {
  const ctx = setup();
  const result = capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base });
  assert.equal(result.captured, true);
  assert.equal(result.snapshotId, "paper-equity:100000");
  assert.equal(result.equityUsdt, 1000);
  assert.equal(result.nextDueAtMs, 160_000);
  assert.equal(ctx.ledger.getEquitySnapshots().length, 1);
  ctx.close();
});

test("does not capture before interval is due and captures at the next due invocation", () => {
  const ctx = setup();
  capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base });
  const early = capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base, nowMs: 159_999, marksAsOfMs: 159_990 });
  assert.equal(early.captured, false);
  assert.equal(early.reason, "INTERVAL_NOT_DUE");
  assert.equal(early.nextDueAtMs, 160_000);
  const due = capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base, nowMs: 160_000, marksAsOfMs: 159_990 });
  assert.equal(due.captured, true);
  assert.equal(ctx.ledger.getEquitySnapshots().length, 2);
  ctx.close();
});

test("persists cadence across ledger reopen and rejects stale or untrusted inputs", () => {
  const ctx = setup();
  capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base });
  ctx.ledger.close();
  const reopened = new SqlitePaperPortfolioLedger({ filename: join(ctx.dir, "ledger.sqlite") });
  assert.equal(reopened.getEquitySnapshots().length, 1);
  const early = capturePaperEquitySnapshot({ ledger: reopened, ...base, nowMs: 159_999, marksAsOfMs: 159_990 });
  assert.equal(early.captured, false);
  reopened.close();
  rmSync(ctx.dir, { recursive: true, force: true });
});

test("rejects invalid schedule, stale marks and invalid equity", () => {
  const ctx = setup();
  assert.throws(() => capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base, intervalMs: 0 }),
    /PAPER_SNAPSHOT_SCHEDULE_INVALID/);
  assert.throws(() => capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base, marksAsOfMs: 60_000 }),
    /PAPER_SNAPSHOT_FRESH_MARKS_REQUIRED/);
  assert.throws(() => capturePaperEquitySnapshot({ ledger: ctx.ledger, ...base, initialEquityUsdt: 0 }),
    /PAPER_SNAPSHOT_INPUT_INVALID/);
  ctx.close();
});

test("requires the durable snapshot ledger interface", () => {
  assert.throws(() => capturePaperEquitySnapshot({ ledger: {}, ...base }),
    /PAPER_SNAPSHOT_LEDGER_REQUIRED/);
});
