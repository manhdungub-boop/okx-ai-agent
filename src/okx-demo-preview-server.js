import { createPreviewServer } from "./preview-server.js";
import { DEFAULT_FUTURES_POLICY, evaluateFuturesProposal } from "./futures-risk-engine.js";
import { createOkxDemoPerformanceProvider } from "./okx-demo-performance-provider.js";
import { syncOkxDemoReadOnlySnapshots } from "./okx-demo-snapshot-sync.js";
import { createOkxDemoSnapshotScheduler } from "./okx-demo-snapshot-scheduler.js";

/**
 * Wires the durable Demo dashboard provider into the authenticated Preview API.
 * Approval storage and strategy storage remain separate dependencies.
 * Demo ticket creation and re-approval default to the isolated Futures risk policy.
 */
export function createOkxDemoPreviewServer({
  mode = "demo", approvalLedger, strategyLedger, accountClient = null, authenticateRequest, getRiskState,
  getSubtypeCatalog = null, getCashBalanceSnapshots = null,
  clock = () => Date.now(), maxEquitySnapshotAgeMs = 30000,
  policy = DEFAULT_FUTURES_POLICY, evaluateRisk = evaluateFuturesProposal, ttlMs, snapshotIntervalMs = 60_000
} = {}) {
  const getDemoPerformance = createOkxDemoPerformanceProvider({
    mode, ledger: strategyLedger, getSubtypeCatalog,
    getCashBalanceSnapshots, clock, maxEquitySnapshotAgeMs
  });
  const preview = createPreviewServer({
    ledger: approvalLedger, authenticateRequest, getRiskState,
    getDemoPerformance, clock, policy, evaluateRisk, ttlMs
  });
  const syncDemoSnapshots = accountClient
    ? () => syncOkxDemoReadOnlySnapshots({ mode, accountClient, ledger: strategyLedger, clock })
    : null;
  const snapshotScheduler = accountClient && strategyLedger
    ? createOkxDemoSnapshotScheduler({ mode, accountClient, ledger: strategyLedger, clock, intervalMs: snapshotIntervalMs })
    : null;
  const runDueDemoSnapshotSync = snapshotScheduler?.runDue ?? null;
  return Object.freeze({ ...preview, getDemoPerformance, syncDemoSnapshots, runDueDemoSnapshotSync });
}
