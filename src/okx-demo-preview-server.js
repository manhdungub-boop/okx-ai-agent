import { createPreviewServer } from "./preview-server.js";
import { createOkxDemoPerformanceProvider } from "./okx-demo-performance-provider.js";

/**
 * Wires the durable Demo dashboard provider into the authenticated Preview API.
 * Approval storage and strategy storage remain separate dependencies.
 */
export function createOkxDemoPreviewServer({
  mode = "demo", approvalLedger, strategyLedger, authenticateRequest, getRiskState,
  getSubtypeCatalog = null, getCashBalanceSnapshots = null,
  clock = () => Date.now(), maxEquitySnapshotAgeMs = 30000,
  policy, evaluateRisk, ttlMs
} = {}) {
  const getDemoPerformance = createOkxDemoPerformanceProvider({
    mode, ledger: strategyLedger, getSubtypeCatalog,
    getCashBalanceSnapshots, clock, maxEquitySnapshotAgeMs
  });
  const preview = createPreviewServer({
    ledger: approvalLedger, authenticateRequest, getRiskState,
    getDemoPerformance, clock, policy, evaluateRisk, ttlMs
  });
  return Object.freeze({ ...preview, getDemoPerformance });
}
