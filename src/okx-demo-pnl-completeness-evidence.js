const EXPECTED_PNL_STREAMS = [
  "okx_demo_fills:BTC-USDT-SWAP", "okx_demo_fills:ETH-USDT-SWAP",
  "okx_demo_funding:BTC-USDT-SWAP", "okx_demo_funding:ETH-USDT-SWAP"
];
const EXPECTED_POSITION_STREAMS = [
  "okx_demo_positions_history:BTC-USDT-SWAP",
  "okx_demo_positions_history:ETH-USDT-SWAP"
];

function fail(code) { throw new Error(code); }
function streamsComplete(rows, expected) {
  if (!Array.isArray(rows)) return false;
  return expected.every(key => rows.some(row => row?.streamKey === key &&
    row.complete === true && Number.isSafeInteger(row.pages) && row.pages > 0 &&
    Number.isSafeInteger(row.rows) && row.rows >= 0));
}

/**
 * Produces an auditable coverage manifest, not a trading authorization.
 * A complete paginator scan proves only coverage of the endpoint's available
 * retention window; it does not prove accounting completeness across all
 * exchange balance movements or closed-position lifecycle events.
 */
export function buildOkxDemoPnlCompletenessEvidence({
  mode, importIntegrity, pnlReconciliation, cashReconciliation,
  billClassification, accountBillPnlReconciliation
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  const integrityPassed = importIntegrity?.mode === "demo" &&
    importIntegrity.readOnly === true && importIntegrity.mutatesLedger === false &&
    importIntegrity.status === "PASS";
  const pnlStreamsComplete = integrityPassed &&
    streamsComplete(importIntegrity.pnlStreams, EXPECTED_PNL_STREAMS);
  const positionStreamsComplete = integrityPassed &&
    streamsComplete(importIntegrity.positionStreams, EXPECTED_POSITION_STREAMS);
  const arithmeticMatched = pnlReconciliation?.mode === "demo" &&
    pnlReconciliation.readOnly === true &&
    pnlReconciliation.positionsHistoryComplete === true &&
    pnlReconciliation.pnlImportComplete === true &&
    pnlReconciliation.instruments?.length === 2 &&
    ["BTC-USDT-SWAP", "ETH-USDT-SWAP"].every(instId =>
      pnlReconciliation.instruments.some(row => row?.instrumentId === instId &&
        row.matchedWithinTolerance === true &&
        row.exchangeComponentConsistency === true));
  const cashMatched = cashReconciliation?.mode === "demo" &&
    cashReconciliation.readOnly === true &&
    cashReconciliation.matchedWithinTolerance === true &&
    cashReconciliation.status === "MATCHED_NOT_PROOF_OF_COMPLETENESS";
  const billsReviewed = billClassification?.mode === "demo" &&
    billClassification.readOnly === true &&
    billClassification.historyComplete === true &&
    billClassification.status === "CLASSIFIED_WITH_NO_PNL_IMPORT" &&
    billClassification.reviewCount === 0;

  const unresolved = [];
  if (!integrityPassed) unresolved.push("IMPORT_INTEGRITY_NOT_PASS");
  if (!pnlStreamsComplete) unresolved.push("PNL_IMPORT_STREAM_COVERAGE_INCOMPLETE");
  if (!positionStreamsComplete) unresolved.push("POSITIONS_HISTORY_STREAM_COVERAGE_INCOMPLETE");
  if (!arithmeticMatched) unresolved.push("PNL_COMPONENT_RECONCILIATION_NOT_MATCHED");
  if (!cashMatched) unresolved.push("USDT_CASH_BALANCE_RECONCILIATION_NOT_CONFIRMED");
  if (!billsReviewed) unresolved.push("ACCOUNT_BILLS_NOT_FULLY_CLASSIFIED");
  const accountBillSourcesMatched = accountBillPnlReconciliation?.mode === "demo" &&
    accountBillPnlReconciliation.readOnly === true &&
    accountBillPnlReconciliation.riskEngineEligible === false &&
    accountBillPnlReconciliation.accountBillsComplete === true &&
    accountBillPnlReconciliation.status === "MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS" &&
    accountBillPnlReconciliation.unresolvedCount === 0;
  if (!accountBillSourcesMatched) unresolved.push("ACCOUNT_BILL_TO_PNL_SOURCE_RECONCILIATION_INCOMPLETE");
  // These are structural limitations of the current data model, even when all
  // current feeds match numerically. Never silently convert a match into proof.
  unresolved.push("EXCHANGE_ENDPOINT_RETENTION_BOUNDARY_NOT_INDEPENDENTLY_PROVEN");
  unresolved.push("POSITION_AGGREGATE_VS_FILL_EVENT_SCOPE_NOT_PROVEN_EQUIVALENT");
  unresolved.push("ALL_ACCOUNT_BALANCE_ADJUSTMENTS_NOT_RECONCILED_TO_TRADING_PNL");

  return Object.freeze({
    mode: "demo", readOnly: true, mutatesLedger: false,
    status: integrityPassed && pnlStreamsComplete && positionStreamsComplete &&
      arithmeticMatched && cashMatched && billsReviewed && accountBillSourcesMatched
      ? "IMPORT_COVERAGE_CONFIRMED_ACCOUNTING_SCOPE_UNPROVEN"
      : "IMPORT_OR_RECONCILIATION_INCOMPLETE",
    riskEngineEligible: false,
    coverage: Object.freeze({
      pnlStreamsComplete, positionStreamsComplete, arithmeticMatched,
      cashMatched, billsReviewed, accountBillSourcesMatched,
      pnlStreamCount: Array.isArray(importIntegrity?.pnlStreams) ? importIntegrity.pnlStreams.length : 0,
      positionStreamCount: Array.isArray(importIntegrity?.positionStreams) ? importIntegrity.positionStreams.length : 0,
      accountBillSourceMatches: accountBillPnlReconciliation?.matchedCount ?? 0,
      accountBillSourceUnresolved: accountBillPnlReconciliation?.unresolvedCount ?? null
    }),
    unresolved: Object.freeze(unresolved)
  });
}
