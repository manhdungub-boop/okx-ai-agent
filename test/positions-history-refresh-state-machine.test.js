import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoPositionsHistoryUpdates } from "../src/okx-demo-position-history-refresh.js";

const instId = "BTC-USDT-SWAP";
const streamKey = "okx_demo_positions_history:" + instId;
const row = (posId, uTime, pnl = "0") => ({
  instType: "SWAP", instId, mgnMode: "isolated", posId, uTime: String(uTime),
  type: "1", realizedPnl: pnl, pnl, fee: "0", fundingFee: "0", liqPenalty: "0"
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "okx-refresh-state-machine-"));
  const filename = join(directory, "ledger.sqlite");
  const ledger = new SqliteStrategyLedger({ filename });
  return {
    directory, filename, ledger,
    close() { this.ledger.close(); rmSync(directory, { recursive: true, force: true }); }
  };
}
function seedBaseline(ledger) {
  ledger.commitPositionsHistoryImportPage({
    streamKey, records: [row("baseline", "1800000000000")],
    cursorUTime: "1800000000000", complete: true, committedAt: 1
  });
}

test("positions-history refresh persists its target and cursor across bounded runs and SQLite reopen", () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    const started = f.ledger.beginPositionsHistoryRefresh({
      streamKey, targetHighWaterUTime: "1800000000000", startedAt: 2
    });
    assert.equal(started.status, "RUNNING");
    const first = f.ledger.commitPositionsHistoryRefreshPage({
      streamKey, records: [row("p1", "1800000003000"), row("p2", "1800000002000")],
      targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000002000",
      reachedTarget: false, committedAt: 3
    });
    assert.equal(first.status, "RUNNING");
    assert.equal(first.appended, 2);
    assert.equal(f.ledger.getPositionsHistoryRefreshState(streamKey).inProgressAfterUTime, "1800000002000");

    f.ledger.close();
    f.ledger = new SqliteStrategyLedger({ filename: f.filename });
    const resumed = f.ledger.getPositionsHistoryRefreshState(streamKey);
    assert.equal(resumed.status, "RUNNING");
    assert.equal(resumed.targetHighWaterUTime, "1800000000000");
    assert.equal(resumed.inProgressAfterUTime, "1800000002000");

    const second = f.ledger.commitPositionsHistoryRefreshPage({
      streamKey, records: [row("p3", "1800000000000")],
      targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000000000",
      reachedTarget: true, committedAt: 4
    });
    assert.equal(second.status, "COMPLETE");
    const final = f.ledger.getPositionsHistoryRefreshState(streamKey);
    assert.equal(final.status, "COMPLETE");
    assert.equal(final.lastSuccessfulHighWaterUTime, "1800000003000");
    assert.equal(final.targetHighWaterUTime, null);
    assert.equal(final.inProgressAfterUTime, null);
    assert.equal(f.ledger.getPositionsHistoryRefreshAudit(streamKey).length, 2);
    assert.equal(f.ledger.getPositionsHistoryHighWater(instId), "1800000003000");
  } finally {
    f.close();
  }
});

test("retained-history exhaustion marks a gap without promoting the successful watermark", () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    f.ledger.beginPositionsHistoryRefresh({
      streamKey, targetHighWaterUTime: "1800000000000", startedAt: 2
    });
    f.ledger.commitPositionsHistoryRefreshPage({
      streamKey, records: [row("newer", "1800000003000")],
      targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000003000",
      reachedTarget: false, committedAt: 3
    });
    const gap = f.ledger.markPositionsHistoryRefreshGap({
      streamKey, targetHighWaterUTime: "1800000000000", committedAt: 4
    });
    assert.equal(gap.status, "HISTORY_GAP");
    assert.equal(gap.lastSuccessfulHighWaterUTime, "1800000000000");
    assert.equal(f.ledger.getPositionsHistoryRefreshState(streamKey).lastSuccessfulHighWaterUTime, "1800000000000");
    assert.throws(() => f.ledger.beginPositionsHistoryRefresh({
      streamKey, targetHighWaterUTime: "1800000000000", startedAt: 5
    }), /OPERATOR_RECOVERY/);
  } finally {
    f.close();
  }
});

test("refresh commit rejects a regressing cursor and leaves the cycle unchanged", () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    f.ledger.beginPositionsHistoryRefresh({
      streamKey, targetHighWaterUTime: "1800000000000", startedAt: 2
    });
    f.ledger.commitPositionsHistoryRefreshPage({
      streamKey, records: [row("p1", "1800000003000")],
      targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000003000",
      reachedTarget: false, committedAt: 3
    });
    assert.throws(() => f.ledger.commitPositionsHistoryRefreshPage({
      streamKey, records: [row("p2", "1800000004000")],
      targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000004000",
      reachedTarget: false, committedAt: 4
    }), /CURSOR_REGRESSION/);
    const state = f.ledger.getPositionsHistoryRefreshState(streamKey);
    assert.equal(state.inProgressAfterUTime, "1800000003000");
    assert.equal(state.pagesCommitted, 1);
    assert.equal(f.ledger.getPositionsHistoryRefreshAudit(streamKey).length, 1);
  } finally {
    f.close();
  }
});

test("Demo refresh importer resumes by persisted cursor and completes only after reaching baseline watermark", async () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    const calls = [];
    const pages = [
      [row("p1", "1800000003000"), row("p2", "1800000002000")],
      [row("baseline", "1800000000000"), row("older", "1799999999000")]
    ];
    const accountClient = {
      getPositionsHistory: async args => {
        calls.push(args);
        return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data: pages.shift() };
      }
    };
    const result = await syncOkxDemoPositionsHistoryUpdates({
      mode: "demo", accountClient, ledger: f.ledger, instId, limit: 2,
      maxPagesPerRun: 5, clock: () => 10
    });
    assert.equal(result.complete, true);
    assert.equal(result.status, "REFRESHED");
    assert.deepEqual(calls.map(call => call.after), [undefined, "1800000002000"]);
    assert.equal(f.ledger.getPositionsHistoryRefreshState(streamKey).status, "COMPLETE");
  } finally {
    f.close();
  }
});
