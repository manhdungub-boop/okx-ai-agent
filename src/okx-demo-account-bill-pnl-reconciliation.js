const SOURCE_BY_CLASSIFICATION = Object.freeze({
  TRADE_BILL_REQUIRES_FILL_RECONCILIATION: "okx_demo_fills",
  FUNDING_FEE_REQUIRES_DEDUPLICATION: "okx_demo_funding"
});
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }

/**
 * Cross-references trade/funding account bills against normalized PnL events
 * using the exchange bill ID and instrument. This is a de-duplication and
 * traceability check only; it cannot prove account-wide PnL completeness.
 */
export function reconcileOkxDemoAccountBillsToPnlLedger({
  mode, ledger, billClassification, toleranceUsdt = 0.000001
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!ledger || typeof ledger.getAccountBills !== "function" ||
      typeof ledger.getEvents !== "function" ||
      typeof ledger.getAccountBillsCheckpoint !== "function") {
    fail("ACCOUNT_BILLS_RECONCILIATION_LEDGER_REQUIRED");
  }
  if (!billClassification || billClassification.mode !== "demo" ||
      billClassification.readOnly !== true || !Array.isArray(billClassification.items)) {
    fail("ACCOUNT_BILL_CLASSIFICATION_REQUIRED");
  }
  if (typeof toleranceUsdt !== "number" || !Number.isFinite(toleranceUsdt) || toleranceUsdt < 0) {
    fail("INVALID_RECONCILIATION_TOLERANCE");
  }
  const checkpoint = ledger.getAccountBillsCheckpoint("okx_demo_account_bills:USDT");
  if (!checkpoint) fail("ACCOUNT_BILLS_IMPORT_CHECKPOINT_REQUIRED");
  const rawRows = ledger.getAccountBills();
  const events = ledger.getEvents({ eventType: "realized_pnl" });
  if (!Array.isArray(rawRows) || !Array.isArray(events)) fail("ACCOUNT_BILLS_RECONCILIATION_DATA_INVALID");

  const eventByRef = new Map();
  for (const event of events) {
    if (!event || !["okx_demo_fills", "okx_demo_funding"].includes(event.source)) continue;
    if (typeof event.sourceRef !== "string" || !event.sourceRef ||
        typeof event.pnlUsdt !== "number" || !Number.isFinite(event.pnlUsdt) ||
        !INSTRUMENTS.has(event.details?.instrumentId)) fail("PNL_LEDGER_EVENT_INVALID");
    const key = event.source + ":" + event.sourceRef;
    if (eventByRef.has(key)) fail("PNL_LEDGER_DUPLICATE_SOURCE_REF");
    eventByRef.set(key, event);
  }

  const rawByBillId = new Map();
  for (const entry of rawRows) {
    const row = entry?.raw;
    if (!row || typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
        rawByBillId.has(row.billId)) fail("ACCOUNT_BILLS_RAW_LEDGER_INVALID");
    rawByBillId.set(row.billId, row);
  }

  const matches = [];
  const unresolved = [];
  const matchedEventKeys = new Set();
  for (const bill of billClassification.items) {
    const source = SOURCE_BY_CLASSIFICATION[bill.classification];
    if (!source) continue;
    const row = rawByBillId.get(bill.billId);
    if (!row || !INSTRUMENTS.has(row.instId)) {
      unresolved.push({ billId: bill.billId, reason: "BILL_INSTRUMENT_OR_RAW_RECORD_MISSING" });
      continue;
    }
    const sourceRef = row.instId + ":" + row.billId;
    const key = source + ":" + sourceRef;
    const event = eventByRef.get(key);
    if (!event) {
      unresolved.push({ billId: bill.billId, sourceRef, reason: "NORMALIZED_PNL_EVENT_MISSING" });
      continue;
    }
    const amount = Number(row.balChg);
    if (!Number.isFinite(amount) || Math.abs(amount - event.pnlUsdt) > toleranceUsdt) {
      unresolved.push({ billId: bill.billId, sourceRef, reason: "ACCOUNT_BILL_LEDGER_AMOUNT_MISMATCH" });
      continue;
    }
    matches.push(Object.freeze({
      billId: bill.billId, source, sourceRef, instrumentId: row.instId,
      accountBillBalanceChangeUsdt: amount, ledgerPnlUsdt: event.pnlUsdt,
      differenceUsdt: amount - event.pnlUsdt
    }));
    matchedEventKeys.add(key);
  }

  const relevantEventKeys = [...eventByRef.keys()];
  for (const key of relevantEventKeys) {
    if (!matchedEventKeys.has(key)) unresolved.push({
      sourceRef: key.slice(key.indexOf(":") + 1),
      reason: "ACCOUNT_BILL_SOURCE_REFERENCE_MISSING"
    });
  }

  return Object.freeze({
    mode: "demo", readOnly: true, riskEngineEligible: false,
    status: checkpoint.complete === true && unresolved.length === 0
      ? "MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS"
      : checkpoint.complete !== true ? "ACCOUNT_BILLS_HISTORY_INCOMPLETE"
      : "ACCOUNT_BILL_SOURCE_RECONCILIATION_GAP",
    accountBillsComplete: checkpoint.complete === true,
    matchedCount: matches.length,
    unresolvedCount: unresolved.length,
    matches: Object.freeze(matches),
    unresolved: Object.freeze(unresolved),
    limitations: Object.freeze([
      "Matches only recognized trade/funding bill categories by instrument and exchange bill ID.",
      "A source-reference match does not prove exchange retention-window completeness or account-wide balance accounting.",
      "Liquidation, ADL, transfers, margin movements, interest, fee adjustments and unknown categories require independent classification and reconciliation.",
      "This diagnostic is never realized PnL and never authorizes Risk Engine proposals."
    ])
  });
}
