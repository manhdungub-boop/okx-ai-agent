import { auditOkxDemoImportIntegrity } from "./okx-demo-import-integrity.js";
import { reconcileOkxDemoPnlFromPersistentLedger } from "./okx-demo-pnl-reconciliation.js";
import { reconcileOkxDemoCashBalanceFromLedger } from "./okx-demo-cash-balance-reconciliation.js";
import { classifyPersistedOkxDemoAccountBills } from "./okx-demo-account-bill-classifier.js";
import { buildOkxDemoPerformanceDashboard } from "./okx-demo-performance-dashboard.js";
import { buildOkxDemoPnlCompletenessEvidence } from "./okx-demo-pnl-completeness-evidence.js";
import { reconcileOkxDemoAccountBillsToPnlLedger } from "./okx-demo-account-bill-pnl-reconciliation.js";

/**
 * Composes the read-only dashboard from durable Demo ledger state.
 * Optional providers may supply the current subtype catalog and two trusted
 * cash-balance snapshots. This module never calls the exchange or writes data.
 */
export function createOkxDemoPerformanceProvider({
  mode, ledger, getSubtypeCatalog = null, getCashBalanceSnapshots = null,
  clock = () => Date.now(), maxEquitySnapshotAgeMs = 30000
} = {}) {
  if (mode !== "demo") throw new Error("DEMO_MODE_REQUIRED");
  if (!ledger || typeof ledger.getEvents !== "function") throw new Error("DEMO_DASHBOARD_LEDGER_REQUIRED");
  if (typeof clock !== "function" ||
      (getSubtypeCatalog !== null && typeof getSubtypeCatalog !== "function") ||
      (getCashBalanceSnapshots !== null && typeof getCashBalanceSnapshots !== "function")) {
    throw new Error("DEMO_DASHBOARD_PROVIDER_CONFIGURATION_INVALID");
  }

  return async function getDemoPerformance() {
    const nowMs = clock();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("DEMO_DASHBOARD_TIME_INVALID");

    let importIntegrity;
    try {
      importIntegrity = auditOkxDemoImportIntegrity({ mode, ledger });
    } catch {
      importIntegrity = Object.freeze({
        mode: "demo", readOnly: true, mutatesLedger: false,
        status: "FAIL", complete: false
      });
    }

    let pnlReconciliation = null;
    if (importIntegrity.status === "PASS") {
      try {
        pnlReconciliation = reconcileOkxDemoPnlFromPersistentLedger({
          mode, ledger, windowStart: 0, windowEnd: nowMs
        });
      } catch {
        pnlReconciliation = Object.freeze({
          mode: "demo", readOnly: true,
          status: "RECONCILIATION_UNAVAILABLE", riskEngineEligible: false
        });
      }
    }

    let billClassification = null;
    if (getSubtypeCatalog) {
      try {
        const subtypeCatalog = await getSubtypeCatalog();
        billClassification = classifyPersistedOkxDemoAccountBills({
          mode, ledger, subtypeCatalog
        });
      } catch {
        billClassification = Object.freeze({
          mode: "demo", readOnly: true, status: "REVIEW_REQUIRED",
          historyComplete: false, riskEngineEligible: false
        });
      }
    }

    let accountBillPnlReconciliation = null;
    if (billClassification?.mode === "demo" && billClassification.readOnly === true) {
      try {
        accountBillPnlReconciliation = reconcileOkxDemoAccountBillsToPnlLedger({
          mode, ledger, billClassification
        });
      } catch {
        accountBillPnlReconciliation = Object.freeze({
          mode: "demo", readOnly: true, riskEngineEligible: false,
          status: "ACCOUNT_BILL_SOURCE_RECONCILIATION_UNAVAILABLE",
          unresolvedCount: null
        });
      }
    }

    let cashReconciliation = null;
    try {
      let snapshots;
      if (getCashBalanceSnapshots) {
        snapshots = await getCashBalanceSnapshots();
      } else if (typeof ledger.getCashBalanceSnapshots === "function") {
        const persisted = ledger.getCashBalanceSnapshots({ limit: 10000 });
        const toTrustedResponse = snapshot => ({
          source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
          data: [{ details: [{
            ccy: "USDT", cashBal: String(snapshot.cashBalanceUsdt),
            uTime: String(snapshot.occurredAt)
          }] }]
        });
        if (persisted.length >= 2) snapshots = {
          openingSnapshot: toTrustedResponse(persisted[0]),
          closingSnapshot: toTrustedResponse(persisted.at(-1))
        };
      }
      if (snapshots?.openingSnapshot && snapshots?.closingSnapshot) {
        cashReconciliation = reconcileOkxDemoCashBalanceFromLedger({
          mode, ledger,
          openingSnapshot: snapshots.openingSnapshot,
          closingSnapshot: snapshots.closingSnapshot
        });
      }
    } catch {
      cashReconciliation = Object.freeze({
        mode: "demo", readOnly: true, status: "RECONCILIATION_UNAVAILABLE",
        riskEngineEligible: false
      });
    }

    const pnlCompletenessEvidence = buildOkxDemoPnlCompletenessEvidence({
      mode, importIntegrity, pnlReconciliation, cashReconciliation, billClassification, accountBillPnlReconciliation
    });

    return buildOkxDemoPerformanceDashboard({
      mode, ledger, importIntegrity, pnlReconciliation, pnlCompletenessEvidence, accountBillPnlReconciliation,
      cashReconciliation, billClassification, nowMs,
      maxEquitySnapshotAgeMs
    });
  };
}
