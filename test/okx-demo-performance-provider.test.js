import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoPerformanceProvider } from "../src/okx-demo-performance-provider.js";

const at = 1800000000000;
function completeLedger() {
  const pnl = [
    "okx_demo_fills:BTC-USDT-SWAP", "okx_demo_fills:ETH-USDT-SWAP",
    "okx_demo_funding:BTC-USDT-SWAP", "okx_demo_funding:ETH-USDT-SWAP"
  ];
  const positions = [
    "okx_demo_positions_history:BTC-USDT-SWAP",
    "okx_demo_positions_history:ETH-USDT-SWAP"
  ];
  const bills = "okx_demo_account_bills:USDT";
  const checkpoint = streamKey => ({
    streamKey, cursorBillId: null, cursorUTime: null,
    complete: true, updatedAt: at, pagesCommitted: 1, rowsCommitted: 0
  });
  const audit = streamKey => [{
    streamKey, cursorBillId: null, cursorUTime: null, complete: true,
    committedAt: at, pageRows: 0, pagesCommitted: 1, rowsCommitted: 0
  }];
  return {
    getEvents: () => [],
    getImportCheckpoint: key => pnl.includes(key) ? checkpoint(key) : null,
    getImportCheckpointAudit: key => pnl.includes(key) ? audit(key) : [],
    getPositionsHistoryCheckpoint: key => positions.includes(key) ? checkpoint(key) : null,
    getPositionsHistoryCheckpointAudit: key => positions.includes(key) ? audit(key) : [],
    getPositionsHistory: () => [],
    getAccountBillsCheckpoint: key => key === bills ? checkpoint(key) : null,
    getAccountBillsCheckpointAudit: key => key === bills ? audit(key) : [],
    getAccountBills: () => []
  };
}

test("composes a source-separated dashboard from durable Demo ledger without exchange calls or writes", async () => {
  const ledger = completeLedger();
  const provider = createOkxDemoPerformanceProvider({
    mode: "demo", ledger, clock: () => at + 1000,
    getSubtypeCatalog: async () => ({
      source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data: []
    })
  });
  const report = await provider();
  assert.equal(report.reportType, "OKX_DEMO_PERFORMANCE_DASHBOARD");
  assert.equal(report.mode, "demo");
  assert.equal(report.readOnly, true);
  assert.equal(report.mutatesLedger, false);
  assert.equal(report.riskEngineEligible, false);
  assert.equal(report.orderExecution, false);
  assert.equal(report.reconciliation.importIntegrity, "PASS");
  assert.equal(report.reconciliation.allImportStreamsComplete, true);
  assert.equal(report.reconciliation.pnl, "MATCHED_NOT_PROOF_OF_COMPLETENESS");
  assert.equal(report.reconciliation.pnlCompleteness, "IMPORT_OR_RECONCILIATION_INCOMPLETE");
  assert.equal(report.riskEngineEligible, false);
  assert.ok(report.reconciliation.pnlCompletenessUnresolved.includes("EXCHANGE_ENDPOINT_RETENTION_BOUNDARY_NOT_INDEPENDENTLY_PROVEN"));
  assert.ok(report.reconciliation.pnlCompletenessUnresolved.includes("USDT_CASH_BALANCE_RECONCILIATION_NOT_CONFIRMED"));
  assert.ok(report.attention.includes("PNL_ACCOUNTING_SCOPE_UNPROVEN"));
  assert.equal(report.reconciliation.accountBills, "CLASSIFIED_WITH_NO_PNL_IMPORT");
  assert.equal(report.reconciliation.cashBalance, "NOT_PROVIDED");
  assert.equal(report.status, "ATTENTION_REQUIRED");
  assert.ok(report.attention.includes("EQUITY_SNAPSHOT_MISSING"));
  assert.ok(report.attention.includes("CASH_RECONCILIATION_NOT_CONFIRMED"));
});

test("fails closed to an attention report when persisted import audit is inconsistent", async () => {
  const ledger = completeLedger();
  ledger.getImportCheckpointAudit = () => [];
  const provider = createOkxDemoPerformanceProvider({
    mode: "demo", ledger, clock: () => at + 1000
  });
  const report = await provider();
  assert.equal(report.reconciliation.importIntegrity, "FAIL");
  assert.equal(report.status, "ATTENTION_REQUIRED");
  assert.ok(report.attention.includes("IMPORT_INTEGRITY_FAILED"));
  assert.equal(report.riskEngineEligible, false);
});

test("requires Demo mode and a durable ledger at provider construction", () => {
  assert.throws(() => createOkxDemoPerformanceProvider({ mode: "live", ledger: completeLedger() }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoPerformanceProvider({ mode: "demo" }), /DEMO_DASHBOARD_LEDGER_REQUIRED/);
});

test("reconciles persisted cash snapshots without an injected external provider", async () => {
  const ledger = completeLedger();
  ledger.getCashBalanceSnapshots = () => [
    { snapshotId: "open", occurredAt: at - 2000, cashBalanceUsdt: 50 },
    { snapshotId: "close", occurredAt: at - 1000, cashBalanceUsdt: 50 }
  ];
  const report = await createOkxDemoPerformanceProvider({
    mode: "demo", ledger, clock: () => at + 1000,
    getSubtypeCatalog: async () => ({
      source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data: []
    })
  })();
  assert.equal(report.reconciliation.cashBalance, "MATCHED_NOT_PROOF_OF_COMPLETENESS");
  assert.equal(report.reconciliation.accountBills, "CLASSIFIED_WITH_NO_PNL_IMPORT");
  assert.equal(report.riskEngineEligible, false);
});
