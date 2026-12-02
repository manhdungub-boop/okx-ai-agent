import { createOkxDemoWebCryptoSigner } from "./okx-demo-webcrypto-signer.js";
import { createOkxDemoWorkerAccountClient } from "./okx-demo-worker-account-client.js";
import { syncOkxDemoReadOnlySnapshots } from "./okx-demo-snapshot-sync.js";
import { runOkxDemoExecutionMonitorCron } from "./okx-demo-execution-monitor-cron.js";
import { getOkxDemoExecutionLedgerStub } from "./okx-demo-execution-ledger-binding.js";
export { OkxDemoSnapshotLedger } from "./okx-demo-durable-object-ledger.js";

const MIN_INTERVAL_MS = 60_000;
const LEASE_MS = 30_000;
const OBJECT_NAME = "okx-demo-preview-single-account";

function fail(code) { throw new Error(code); }

/**
 * Bounded Cron entry point for an isolated Preview Worker.
 * No public HTTP API is exposed. Only scheduled() may initiate Demo GET calls.
 */
export async function runOkxDemoSnapshotCron(env, clock = () => Date.now()) {
  if (!env || env.OKX_DEMO_MODE !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!env.OKX_DEMO_LEDGER || typeof env.OKX_DEMO_LEDGER.idFromName !== "function" ||
      typeof env.OKX_DEMO_LEDGER.get !== "function") fail("DEMO_LEDGER_BINDING_REQUIRED");
  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_SCHEDULER_CLOCK");

  const id = env.OKX_DEMO_LEDGER.idFromName(OBJECT_NAME);
  const ledger = env.OKX_DEMO_LEDGER.get(id);
  const latest = await ledger.getLatestSnapshotTimes();
  const times = [latest?.equitySnapshotAt ?? null, latest?.cashBalanceSnapshotAt ?? null]
    .filter(value => value !== null);
  if (times.some(value => !Number.isSafeInteger(value) || value <= 0 || value > now)) {
    return Object.freeze({
      status: "ATTENTION_REQUIRED", reason: "SNAPSHOT_CLOCK_SKEW",
      mode: "demo", readOnly: true, orderExecution: false
    });
  }
  const due = times.length !== 2 || times.some(value => now - value >= MIN_INTERVAL_MS);
  if (!due) {
    return Object.freeze({
      status: "NOT_DUE", mode: "demo", readOnly: true, orderExecution: false,
      nextDueAt: Math.min(...times) + MIN_INTERVAL_MS
    });
  }

  const token = globalThis.crypto?.randomUUID?.();
  if (!token) fail("SECURE_RANDOM_UNAVAILABLE");
  const lease = await ledger.claimSnapshotRun({ token, now, leaseMs: LEASE_MS });
  if (!lease?.claimed) {
    return Object.freeze({
      status: "SKIPPED_ALREADY_RUNNING", mode: "demo",
      readOnly: true, orderExecution: false
    });
  }

  try {
    const signer = createOkxDemoWebCryptoSigner({
      mode: "demo", readOnly: true,
      apiKey: env.OKX_DEMO_API_KEY,
      secretKey: env.OKX_DEMO_SECRET_KEY,
      passphrase: env.OKX_DEMO_PASSPHRASE,
      cryptoProvider: globalThis.crypto,
      clock
    });
    const accountClient = createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer,
      fetchImpl: globalThis.fetch, timeoutMs: 5000
    });
    const sync = await syncOkxDemoReadOnlySnapshots({
      mode: "demo", accountClient, ledger, clock
    });
    return Object.freeze({
      status: sync.equity.status === "ATTENTION_REQUIRED" ||
        sync.cashBalance.status === "ATTENTION_REQUIRED" ? "PARTIAL_OR_FAILED" : "CAPTURE_ATTEMPTED",
      mode: "demo", readOnly: true, orderExecution: false,
      equity: sync.equity.status, cashBalance: sync.cashBalance.status
    });
  } finally {
    await ledger.releaseSnapshotRun({ token });
  }
}

export default {
  async fetch() {
    return new Response("Not Found", { status: 404 });
  },
  async scheduled(_event, env, ctx) {
    const task = runOkxDemoSnapshotCron(env).then(result => {
      if (result.status === "ATTENTION_REQUIRED" || result.status === "PARTIAL_OR_FAILED") {
        console.error("OKX_DEMO_CRON_ATTENTION_REQUIRED");
      }
      return result;
    }).catch(() => {
      // Log only a fixed marker; never expose credentials, signed requests, or exchange payloads.
      console.error("OKX_DEMO_CRON_FAILED");
    });
    ctx.waitUntil(task);

    // Optional, separately gated scheduled reconciliation. This monitor only
    // performs authenticated Demo GETs; it has no order-write client.
    if (env?.OKX_DEMO_EXECUTION_MONITOR_ENABLED === "true") {
      const monitorTask = runOkxDemoExecutionMonitorCron(env).then(result => {
        if (result.status === "ATTENTION_REQUIRED") {
          console.error("OKX_DEMO_EXECUTION_MONITOR_ATTENTION_REQUIRED");
        }
        return result;
      }).catch(async () => {
        // Route failures through the scope-owned Durable Object latch so a
        // scheduled failure blocks new entries and retains a recovery alarm.
        try {
          const ledger=getOkxDemoExecutionLedgerStub(env);
          await ledger.recordScheduledMonitorFailure();
        } catch {
          // Fixed marker only; never log credentials, tokens, or exchange bodies.
        }
        console.error("OKX_DEMO_EXECUTION_MONITOR_FAILED");
      });
      ctx.waitUntil(monitorTask);
    }
  }
};
