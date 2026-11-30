import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoPositionsHistoryUpdates } from "../src/okx-demo-position-history-refresh.js";

const instId = "BTC-USDT-SWAP";
const streamKey = "okx_demo_positions_history:" + instId;
const row = (posId, uTime) => ({
  instType: "SWAP", instId, mgnMode: "isolated", posId, uTime: String(uTime),
  type: "1", realizedPnl: "0", pnl: "0", fee: "0", fundingFee: "0", liqPenalty: "0"
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "okx-refresh-boundary-"));
  const filename = join(directory, "ledger.sqlite");
  const ledger = new SqliteStrategyLedger({ filename });
  return {
    directory, filename, ledger,
    close() {
      this.ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

function seedBaseline(ledger) {
  ledger.commitPositionsHistoryImportPage({
    streamKey,
    records: [row("baseline", "1800000000000")],
    cursorUTime: "1800000000000",
    complete: true,
    committedAt: 1
  });
}

test("page budget returns continuation and resumes from the persisted cursor", async () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    const calls = [];
    const pages = [
      [row("p1", "1800000003000"), row("p2", "1800000002000")],
      [row("baseline", "1800000000000")]
    ];
    const accountClient = {
      getPositionsHistory: async args => {
        calls.push(args);
        return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data: pages.shift() };
      }
    };

    const first = await syncOkxDemoPositionsHistoryUpdates({
      mode: "demo", accountClient, ledger: f.ledger, instId, limit: 2,
      maxPagesPerRun: 1, clock: () => 10
    });
    assert.equal(first.status, "CONTINUATION_REQUIRED");
    assert.equal(first.complete, false);
    assert.equal(first.continuationRequired, true);
    assert.equal(first.pagesThisRun, 1);
    assert.equal(f.ledger.getPositionsHistoryRefreshState(streamKey).status, "RUNNING");
    assert.equal(f.ledger.getPositionsHistoryRefreshState(streamKey).inProgressAfterUTime, "1800000002000");

    const second = await syncOkxDemoPositionsHistoryUpdates({
      mode: "demo", accountClient, ledger: f.ledger, instId, limit: 2,
      maxPagesPerRun: 1, clock: () => 20
    });
    assert.equal(second.status, "REFRESHED");
    assert.equal(second.complete, true);
    assert.equal(second.historyGap, false);
    assert.deepEqual(calls.map(call => call.after), [undefined, "1800000002000"]);
  } finally {
    f.close();
  }
});

test("short page before the baseline target marks a history gap and preserves last success", async () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    const accountClient = {
      getPositionsHistory: async () => ({
        source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [row("newer", "1800000003000")]
      })
    };

    const result = await syncOkxDemoPositionsHistoryUpdates({
      mode: "demo", accountClient, ledger: f.ledger, instId, limit: 2,
      maxPagesPerRun: 5, clock: () => 10
    });
    assert.equal(result.status, "HISTORY_GAP");
    assert.equal(result.complete, false);
    assert.equal(result.historyGap, true);
    const state = f.ledger.getPositionsHistoryRefreshState(streamKey);
    assert.equal(state.status, "HISTORY_GAP");
    assert.equal(state.lastSuccessfulHighWaterUTime, "1800000000000");
    await assert.rejects(() => syncOkxDemoPositionsHistoryUpdates({
      mode: "demo", accountClient, ledger: f.ledger, instId, limit: 2,
      maxPagesPerRun: 1, clock: () => 20
    }), /OPERATOR_RECOVERY/);
  } finally {
    f.close();
  }
});

test("malformed response data cannot advance the durable cursor or append versions", async () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    const accountClient = {
      getPositionsHistory: async () => ({
        source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [row("bad", "not-a-timestamp")]
      })
    };

    await assert.rejects(() => syncOkxDemoPositionsHistoryUpdates({
      mode: "demo", accountClient, ledger: f.ledger, instId, limit: 2,
      maxPagesPerRun: 1, clock: () => 10
    }), /POSITION_HISTORY_RECORD_INVALID/);
    const state = f.ledger.getPositionsHistoryRefreshState(streamKey);
    assert.equal(state.status, "RUNNING");
    assert.equal(state.inProgressAfterUTime, null);
    assert.equal(state.pagesCommitted, 0);
    assert.equal(f.ledger.getPositionsHistoryRefreshAudit(streamKey).length, 0);
    assert.equal(f.ledger.getPositionsHistory(instId).some(item => item.posId === "bad"), false);
  } finally {
    f.close();
  }
});


test("same-uTime position groups may exceed the requested page size without splitting the timestamp group", async () => {
  const f = fixture();
  try {
    seedBaseline(f.ledger);
    const calls = [];
    const pages = [
      [row("same-1", "1800000001000"), row("same-2", "1800000001000"), row("same-3", "1800000001000")],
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
      maxPagesPerRun: 5, clock: () => 30
    });
    assert.equal(result.complete, true);
    assert.equal(result.versionsAppended, 4);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].after, "1800000001000");
    assert.equal(f.ledger.getPositionsHistoryRefreshState(streamKey).status, "COMPLETE");
  } finally {
    f.close();
  }
});
