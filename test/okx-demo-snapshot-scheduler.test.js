import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { createOkxDemoSnapshotScheduler } from "../src/okx-demo-snapshot-scheduler.js";

const start = 1800000000000;
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "okx-demo-scheduler-"));
  const filename = join(directory, "strategy.sqlite");
  return { directory, open: () => new SqliteStrategyLedger({ filename }) };
}
function client(calls, delay) {
  return {
    getBalance: async () => {
      calls.push("cash");
      if (delay) await delay;
      return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ details: [{ ccy: "USDT", cashBal: "49.5", uTime: String(start) }] }] };
    },
    getAccountPositionRisk: async () => {
      calls.push("equity");
      if (delay) await delay;
      return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ ts: String(start), balData: [{ ccy: "USDT", eq: "50" }], posData: [] }] };
    }
  };
}
const clean = temp => rmSync(temp.directory, { recursive: true, force: true });

test("first invocation captures both streams; subsequent invocation is not due", async () => {
  const temp = setup(); const ledger = temp.open(); const calls = [];
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient: client(calls), ledger, clock: () => start + 1000
  });
  const first = await scheduler.runDue();
  assert.equal(first.status, "CAPTURE_ATTEMPTED");
  assert.deepEqual(calls.sort(), ["cash", "equity"]);
  const second = await scheduler.runDue();
  assert.equal(second.status, "NOT_DUE");
  assert.equal(calls.length, 2);
  ledger.close(); clean(temp);
});

test("schedule survives ledger close and reopen without a separate schedule store", async () => {
  const temp = setup(); let ledger = temp.open(); const calls = [];
  const accountClient = client(calls);
  const firstScheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient, ledger, clock: () => start + 1000
  });
  await firstScheduler.runDue();
  ledger.close();

  ledger = temp.open();
  const restarted = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient, ledger, clock: () => start + 30_000
  });
  assert.equal((await restarted.runDue()).status, "NOT_DUE");
  assert.equal(calls.length, 2);
  ledger.close(); clean(temp);
});

test("refreshes when interval elapsed and preserves partial failure status", async () => {
  const temp = setup(); const ledger = temp.open(); const calls = [];
  const accountClient = client(calls);
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient, ledger, clock: () => start + 1000
  });
  await scheduler.runDue();
  const due = createOkxDemoSnapshotScheduler({
    mode: "demo", ledger, clock: () => start + 61_000,
    accountClient: {
      getBalance: async () => { calls.push("cash-failed"); throw new Error("BALANCE_UNAVAILABLE"); },
      getAccountPositionRisk: async () => {
        calls.push("equity-refresh");
        return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
          data: [{ ts: String(start + 60_000), balData: [{ ccy: "USDT", eq: "51" }], posData: [] }] };
      }
    }
  });
  const result = await due.runDue();
  assert.equal(result.status, "PARTIAL_OR_FAILED");
  assert.equal(result.sync.equity.status, "CAPTURED");
  assert.equal(result.sync.cashBalance.status, "ATTENTION_REQUIRED");
  ledger.close(); clean(temp);
});

test("rejects overlapping invocations without making additional exchange calls", async () => {
  const temp = setup(); const ledger = temp.open(); const calls = [];
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient: client(calls, delay), ledger, clock: () => start + 1000
  });
  const active = scheduler.runDue();
  await new Promise(resolve => setImmediate(resolve));
  const overlap = await scheduler.runDue();
  assert.equal(overlap.status, "SKIPPED_ALREADY_RUNNING");
  assert.equal(calls.length, 2);
  release();
  assert.equal((await active).status, "CAPTURE_ATTEMPTED");
  ledger.close(); clean(temp);
});

test("blocks future-dated snapshots and Live mode before exchange calls", async () => {
  const temp = setup(); const ledger = temp.open(); const calls = [];
  ledger.appendEquitySnapshot({ eventId: "future-equity", occurredAt: start + 5000,
    equityUsdt: 50, source: "okx_demo_account_position_risk", sourceRef: "future" });
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient: client(calls), ledger, clock: () => start + 1000
  });
  assert.equal((await scheduler.runDue()).reason, "SNAPSHOT_CLOCK_SKEW");
  assert.equal(calls.length, 0);
  assert.throws(() => createOkxDemoSnapshotScheduler({ mode: "live" }), /DEMO_MODE_REQUIRED/);
  ledger.close(); clean(temp);
});


test("Durable async ledger lease prevents overlapping scheduler instances", async () => {
  const temp = setup(); const baseLedger = temp.open(); const calls = [];
  let held = false;
  let releaseWork;
  const work = new Promise(resolve => { releaseWork = resolve; });
  const ledger = {
    getEvents: async input => baseLedger.getEvents(input),
    getCashBalanceSnapshots: async input => baseLedger.getCashBalanceSnapshots(input),
    appendEquitySnapshot: input => baseLedger.appendEquitySnapshot(input),
    appendCashBalanceSnapshot: input => baseLedger.appendCashBalanceSnapshot(input),
    async claimSnapshotRun({ token }) {
      if (held) return { claimed: false, leaseUntil: start + 30000 };
      held = true; return { claimed: true, token };
    },
    async releaseSnapshotRun({ token }) {
      if (!held || !token) return false;
      held = false; return true;
    }
  };
  const delayedClient = {
    getBalance: async () => {
      calls.push("cash");
      await work;
      return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ details: [{ ccy: "USDT", cashBal: "49.5", uTime: String(start) }] }] };
    },
    getAccountPositionRisk: async () => {
      calls.push("equity");
      await work;
      return { source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ ts: String(start), balData: [{ ccy: "USDT", eq: "50" }], posData: [] }] };
    }
  };
  const options = { mode: "demo", accountClient: delayedClient, ledger, clock: () => start + 1000 };
  const firstScheduler = createOkxDemoSnapshotScheduler(options);
  const secondScheduler = createOkxDemoSnapshotScheduler(options);
  const active = firstScheduler.runDue();
  await new Promise(resolve => setImmediate(resolve));
  const overlap = await secondScheduler.runDue();
  assert.equal(overlap.status, "SKIPPED_LEASE_HELD");
  assert.equal(calls.length, 2);
  releaseWork();
  assert.equal((await active).status, "CAPTURE_ATTEMPTED");
  assert.equal(held, false);
  baseLedger.close(); clean(temp);
});

test("scheduler awaits asynchronous Durable Object ledger reads", async () => {
  const temp = setup(); const baseLedger = temp.open(); const calls = [];
  const ledger = {
    getEvents: async input => baseLedger.getEvents(input),
    getCashBalanceSnapshots: async input => baseLedger.getCashBalanceSnapshots(input),
    appendEquitySnapshot: input => baseLedger.appendEquitySnapshot(input),
    appendCashBalanceSnapshot: input => baseLedger.appendCashBalanceSnapshot(input)
  };
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient: client(calls), ledger,
    clock: () => start + 1000
  });
  assert.equal((await scheduler.runDue()).status, "CAPTURE_ATTEMPTED");
  assert.equal((await scheduler.runDue()).status, "NOT_DUE");
  baseLedger.close(); clean(temp);
});


test("local scheduler guard resets even when Durable Object lease release fails", async () => {
  const temp = setup(); const baseLedger = temp.open(); const calls = [];
  let failRelease = true;
  const ledger = {
    getEvents: async input => baseLedger.getEvents(input),
    getCashBalanceSnapshots: async input => baseLedger.getCashBalanceSnapshots(input),
    appendEquitySnapshot: input => baseLedger.appendEquitySnapshot(input),
    appendCashBalanceSnapshot: input => baseLedger.appendCashBalanceSnapshot(input),
    claimSnapshotRun: async () => ({ claimed: true }),
    releaseSnapshotRun: async () => {
      if (failRelease) {
        failRelease = false;
        throw new Error("LEASE_RELEASE_UNAVAILABLE");
      }
      return true;
    }
  };
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient: client(calls), ledger,
    clock: () => start + 1000
  });
  await assert.rejects(() => scheduler.runDue(), /LEASE_RELEASE_UNAVAILABLE/);
  assert.equal((await scheduler.runDue()).status, "NOT_DUE");
  assert.equal(calls.length, 2);
  baseLedger.close(); clean(temp);
});
