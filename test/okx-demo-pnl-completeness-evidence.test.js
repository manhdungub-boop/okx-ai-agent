import test from "node:test";
import assert from "node:assert/strict";
import { buildOkxDemoPnlCompletenessEvidence } from "../src/okx-demo-pnl-completeness-evidence.js";

const pnlKeys = [
  "okx_demo_fills:BTC-USDT-SWAP", "okx_demo_fills:ETH-USDT-SWAP",
  "okx_demo_funding:BTC-USDT-SWAP", "okx_demo_funding:ETH-USDT-SWAP"
];
const positionKeys = [
  "okx_demo_positions_history:BTC-USDT-SWAP",
  "okx_demo_positions_history:ETH-USDT-SWAP"
];
const importIntegrity = {
  mode:"demo",readOnly:true,mutatesLedger:false,status:"PASS",complete:true,
  pnlStreams:pnlKeys.map(streamKey=>({streamKey,complete:true,pages:1,rows:0})),
  positionStreams:positionKeys.map(streamKey=>({streamKey,complete:true,pages:1,rows:0}))
};
const pnlReconciliation = {
  mode:"demo",readOnly:true,positionsHistoryComplete:true,pnlImportComplete:true,
  instruments:["BTC-USDT-SWAP","ETH-USDT-SWAP"].map(instrumentId=>({
    instrumentId,matchedWithinTolerance:true,exchangeComponentConsistency:true
  }))
};
const cashReconciliation = {
  mode:"demo",readOnly:true,status:"MATCHED_NOT_PROOF_OF_COMPLETENESS",
  matchedWithinTolerance:true
};
const billClassification = {
  mode:"demo",readOnly:true,historyComplete:true,
  status:"CLASSIFIED_WITH_NO_PNL_IMPORT",reviewCount:0
};
const accountBillPnlReconciliation = {
  mode:"demo",readOnly:true,riskEngineEligible:false,accountBillsComplete:true,
  status:"MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS",
  matchedCount:6,unresolvedCount:0
};


test("reports complete import coverage but never upgrades numerical matches to accounting proof",()=>{
  const result=buildOkxDemoPnlCompletenessEvidence({
    mode:"demo",importIntegrity,pnlReconciliation,cashReconciliation,billClassification,accountBillPnlReconciliation
  });
  assert.equal(result.status,"IMPORT_COVERAGE_CONFIRMED_ACCOUNTING_SCOPE_UNPROVEN");
  assert.equal(result.riskEngineEligible,false);
  assert.equal(result.coverage.pnlStreamsComplete,true);
  assert.equal(result.coverage.positionStreamsComplete,true);
  assert.equal(result.coverage.arithmeticMatched,true);
  assert.equal(result.coverage.cashMatched,true);
  assert.equal(result.coverage.billsReviewed,true);
  assert.equal(result.coverage.accountBillSourcesMatched,true);
  assert.equal(result.coverage.accountBillSourceMatches,6);
  assert.ok(result.unresolved.includes("EXCHANGE_ENDPOINT_RETENTION_BOUNDARY_NOT_INDEPENDENTLY_PROVEN"));
  assert.ok(result.unresolved.includes("POSITION_AGGREGATE_VS_FILL_EVENT_SCOPE_NOT_PROVEN_EQUIVALENT"));
  assert.ok(result.unresolved.includes("ALL_ACCOUNT_BALANCE_ADJUSTMENTS_NOT_RECONCILED_TO_TRADING_PNL"));
});

test("marks incomplete import audit and missing cash reconciliation as unresolved",()=>{
  const result=buildOkxDemoPnlCompletenessEvidence({
    mode:"demo",
    importIntegrity:{...importIntegrity,pnlStreams:importIntegrity.pnlStreams.slice(1)},
    pnlReconciliation,cashReconciliation:null,billClassification
  });
  assert.equal(result.status,"IMPORT_OR_RECONCILIATION_INCOMPLETE");
  assert.equal(result.riskEngineEligible,false);
  assert.ok(result.unresolved.includes("PNL_IMPORT_STREAM_COVERAGE_INCOMPLETE"));
  assert.ok(result.unresolved.includes("USDT_CASH_BALANCE_RECONCILIATION_NOT_CONFIRMED"));
});

test("requires Demo mode",()=>{
  assert.throws(()=>buildOkxDemoPnlCompletenessEvidence({mode:"live"}),/DEMO_MODE_REQUIRED/);
});
