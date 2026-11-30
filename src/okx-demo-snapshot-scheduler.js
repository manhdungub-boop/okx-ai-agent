import { syncOkxDemoReadOnlySnapshots } from "./okx-demo-snapshot-sync.js";

const MIN_INTERVAL_MS = 60_000;
const DEFAULT_LEASE_MS = 30_000;

function latestTimestamp(rows, field) {
  if (!Array.isArray(rows)) throw new Error("SNAPSHOT_LEDGER_READ_INVALID");
  let latest = null;
  for (const row of rows) {
    const value = row?.[field];
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error("SNAPSHOT_LEDGER_TIMESTAMP_INVALID");
    latest = latest === null ? value : Math.max(latest, value);
  }
  return latest;
}

/**
 * Restart-safe, invocation-driven scheduler.
 * Durable Object ledgers additionally provide a cross-isolate lease so two
 * Worker invocations cannot capture the same snapshot interval concurrently.
 * Local test ledgers may omit lease methods; those retain the in-process guard.
 */
export function createOkxDemoSnapshotScheduler({
  mode, accountClient, ledger, clock = () => Date.now(),
  intervalMs = MIN_INTERVAL_MS, leaseMs = DEFAULT_LEASE_MS
} = {}) {
  if (mode !== "demo") throw new Error("DEMO_MODE_REQUIRED");
  if (!accountClient || !ledger ||
      typeof ledger.getEvents !== "function" ||
      typeof ledger.getCashBalanceSnapshots !== "function") {
    throw new Error("SNAPSHOT_SCHEDULER_DEPENDENCIES_REQUIRED");
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS) {
    throw new Error("SNAPSHOT_INTERVAL_TOO_SHORT");
  }
  const supportsDurableLease = typeof ledger.claimSnapshotRun === "function" &&
    typeof ledger.releaseSnapshotRun === "function";
  if ((typeof ledger.claimSnapshotRun === "function") !==
      (typeof ledger.releaseSnapshotRun === "function")) {
    throw new Error("SNAPSHOT_SCHEDULER_LEASE_CONFIGURATION_INVALID");
  }
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 5000 || leaseMs > 120000) {
    throw new Error("INVALID_SNAPSHOT_RUN_LEASE");
  }
  let running = false;

  async function runDue() {
    if (running) {
      return Object.freeze({
        status: "SKIPPED_ALREADY_RUNNING", mode: "demo",
        readOnly: true, orderExecution: false
      });
    }
    running = true;
    let leaseToken;
    let leaseClaimed = false;
    try {
      const now = clock();
      if (!Number.isSafeInteger(now) || now <= 0) throw new Error("INVALID_SCHEDULER_CLOCK");

      const [equityRows, cashRows] = await Promise.all([
        ledger.getEvents({ eventType: "equity_snapshot" }),
        ledger.getCashBalanceSnapshots()
      ]);
      const lastEquityAt = latestTimestamp(equityRows, "occurredAt");
      const lastCashAt = latestTimestamp(cashRows, "occurredAt");
      const timestamps = [lastEquityAt, lastCashAt].filter(value => value !== null);

      if (timestamps.some(value => value > now)) {
        return Object.freeze({
          status: "ATTENTION_REQUIRED", reason: "SNAPSHOT_CLOCK_SKEW",
          mode: "demo", readOnly: true, orderExecution: false,
          lastEquityAt, lastCashAt
        });
      }

      const due = timestamps.length !== 2 ||
        timestamps.some(value => now - value >= intervalMs);
      if (!due) {
        return Object.freeze({
          status: "NOT_DUE", mode: "demo", readOnly: true,
          orderExecution: false, lastEquityAt, lastCashAt,
          nextDueAt: Math.min(lastEquityAt, lastCashAt) + intervalMs
        });
      }

      if (supportsDurableLease) {
        const randomUUID = globalThis.crypto?.randomUUID;
        if (typeof randomUUID !== "function") {
          throw new Error("SNAPSHOT_LEASE_SECURE_RANDOM_UNAVAILABLE");
        }
        leaseToken = randomUUID.call(globalThis.crypto);
        const claim = await ledger.claimSnapshotRun({ token: leaseToken, now, leaseMs });
        if (!claim?.claimed) {
          return Object.freeze({
            status: "SKIPPED_LEASE_HELD", mode: "demo", readOnly: true,
            orderExecution: false, leaseUntil: claim?.leaseUntil ?? null
          });
        }
        leaseClaimed = true;
      }

      const sync = await syncOkxDemoReadOnlySnapshots({
        mode, accountClient, ledger, clock
      });
      return Object.freeze({
        status: sync.equity.status === "ATTENTION_REQUIRED" ||
          sync.cashBalance.status === "ATTENTION_REQUIRED" ? "PARTIAL_OR_FAILED" : "CAPTURE_ATTEMPTED",
        mode: "demo", readOnly: true, orderExecution: false,
        intervalMs, lastEquityAt, lastCashAt, sync
      });
    } finally {
      try {
        if (leaseClaimed) await ledger.releaseSnapshotRun({ token: leaseToken });
      } finally {
        // A failed remote lease release must never wedge this isolate forever.
        running = false;
      }
    }
  }

  return Object.freeze({ runDue, intervalMs, mode: "demo", readOnly: true });
}
