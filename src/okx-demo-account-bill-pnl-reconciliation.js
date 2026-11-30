const SOURCE_BY_CLASSIFICATION = Object.freeze({
  TRADE_BILL_REQUIRES_FILL_RECONCILIATION: "okx_demo_fills",
  FUNDING_FEE_REQUIRES_DEDUPLICATION: "okx_demo_funding",
  LIQUIDATION_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION: "okx_demo_fills",
  ADL_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION: "okx_demo_fills"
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
  const feeComponentMatches = [];
  const pnlComponentMatches = [];
  const unresolved = [];
  const matchedByClass = Object.create(null);
  const matchedEventKeys = new Set();
  const classifiedBillIds = new Set();
  const duplicateClassificationIds = new Set();
  for (const bill of billClassification.items) {
    if (!bill || typeof bill.billId !== "string" || !/^\d{1,24}$/.test(bill.billId)) {
      unresolved.push({ billId: bill?.billId ?? null, reason: "CLASSIFICATION_BILL_ID_INVALID" });
      continue;
    }
    if (classifiedBillIds.has(bill.billId)) {
      duplicateClassificationIds.add(bill.billId);
      unresolved.push({ billId: bill.billId, reason: "DUPLICATE_CLASSIFICATION_BILL_ID" });
      continue;
    }
    classifiedBillIds.add(bill.billId);
    if (!rawByBillId.has(bill.billId)) {
      unresolved.push({ billId: bill.billId, reason: "CLASSIFICATION_REFERENCES_MISSING_RAW_BILL" });
    }
  }
  for (const billId of rawByBillId.keys()) {
    if (!classifiedBillIds.has(billId)) unresolved.push({
      billId, reason: "RAW_ACCOUNT_BILL_MISSING_CLASSIFICATION"
    });
  }
  for (const bill of billClassification.items) {
    if (!bill || typeof bill.billId !== "string" || !/^\d{1,24}$/.test(bill.billId) ||
        duplicateClassificationIds.has(bill.billId) || !rawByBillId.has(bill.billId)) continue;
    const source = SOURCE_BY_CLASSIFICATION[bill.classification];
    if (!source) {
      const nonPnlMovement = bill.pnlTreatment === "EXCLUDE_FROM_TRADING_PNL";
      unresolved.push({
        billId: bill.billId ?? null,
        classification: bill.classification ?? "MISSING_CLASSIFICATION",
        balanceChangeUsdt: Number.isFinite(bill.balanceChangeUsdt) ? bill.balanceChangeUsdt : null,
        reason: nonPnlMovement
          ? "NON_PNL_BALANCE_MOVEMENT_REQUIRES_SEPARATE_RECONCILIATION"
          : "ACCOUNT_BILL_CLASSIFICATION_REQUIRES_REVIEW"
      });
      continue;
    }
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
    if (source === "okx_demo_fills") {
      if (row.fee !== undefined && row.fee !== null && row.fee !== "") {
        const billFee = Number(row.fee);
        const fillFee = event.details?.feeUsdt;
        if (!Number.isFinite(billFee) || typeof fillFee !== "number" || !Number.isFinite(fillFee) || Math.abs(billFee - fillFee) > toleranceUsdt) {
          unresolved.push({ billId: bill.billId, sourceRef, reason: "ACCOUNT_BILL_FILL_FEE_MISMATCH" });
        } else {
          feeComponentMatches.push(Object.freeze({ billId: bill.billId, sourceRef, tradeId: row.tradeId ?? null, feeUsdt: billFee, fillFeeUsdt: fillFee, differenceUsdt: billFee - fillFee }));
        }
      }
      if (row.pnl !== undefined && row.pnl !== null && row.pnl !== "") {
        const billPnl = Number(row.pnl);
        const fillPnl = event.details?.fillPnlUsdt;
        if (!Number.isFinite(billPnl) || typeof fillPnl !== "number" || !Number.isFinite(fillPnl) || Math.abs(billPnl - fillPnl) > toleranceUsdt) {
          unresolved.push({ billId: bill.billId, sourceRef, reason: "ACCOUNT_BILL_FILL_PNL_MISMATCH" });
        } else {
          pnlComponentMatches.push(Object.freeze({ billId: bill.billId, sourceRef, tradeId: row.tradeId ?? null, pnlUsdt: billPnl, fillPnlUsdt: fillPnl, differenceUsdt: billPnl - fillPnl }));
        }
      }
      if (typeof row.tradeId === "string" && row.tradeId !== "" && row.tradeId !== event.details?.tradeId) {
        unresolved.push({ billId: bill.billId, sourceRef, reason: "ACCOUNT_BILL_TRADE_ID_MISMATCH" });
      }
      if (typeof row.ordId === "string" && row.ordId !== "" && row.ordId !== event.details?.orderId) {
        unresolved.push({ billId: bill.billId, sourceRef, reason: "ACCOUNT_BILL_ORDER_ID_MISMATCH" });
      }
    }
    matches.push(Object.freeze({
      billId: bill.billId, source, sourceRef, instrumentId: row.instId,
      accountBillBalanceChangeUsdt: amount, ledgerPnlUsdt: event.pnlUsdt,
      differenceUsdt: amount - event.pnlUsdt
    }));
    matchedEventKeys.add(key);
    matchedByClass[bill.classification] = (matchedByClass[bill.classification] ?? 0) + 1;
  }

  const interestComponentMatches = [];
  for (const [billId, row] of rawByBillId) {
    const classified = billClassification.items.find(item => item?.billId === billId);
    if (!classified) continue;
    const rawInterest = row.interest === undefined || row.interest === null || row.interest === ""
      ? null : Number(row.interest);
    const classifiedInterest = classified.interestAmountUsdt ?? null;
    if ((rawInterest !== null && !Number.isFinite(rawInterest)) ||
        (rawInterest === null) !== (classifiedInterest === null) ||
        (rawInterest !== null && (typeof classifiedInterest !== "number" ||
          !Number.isFinite(classifiedInterest) || Math.abs(rawInterest - classifiedInterest) > toleranceUsdt))) {
      unresolved.push({ billId, reason: "ACCOUNT_BILL_INTEREST_FIELD_CLASSIFICATION_MISMATCH" });
      continue;
    }
    if (rawInterest !== null && rawInterest !== 0) {
      interestComponentMatches.push(Object.freeze({
        billId, interestUsdt: rawInterest,
        status: "RAW_BILL_FIELD_COVERAGE_ONLY_NOT_INDEPENDENT_SOURCE_RECONCILIATION"
      }));
    }
  }

  const positionHistoryEvidence = {};
  if (typeof ledger.getPositionsHistory === "function") {
    for (const instrumentId of INSTRUMENTS) {
      const rows = ledger.getPositionsHistory(instrumentId);
      if (!Array.isArray(rows)) fail("LIQUIDATION_POSITION_HISTORY_INVALID");
      const liquidationRows = rows.filter(row => ["3", "4"].includes(row?.type));
      const adlRows = rows.filter(row => ["5", "6"].includes(row?.type));
      const sum = (list, field) => list.reduce((total, row) => {
        const value = row?.[field];
        if (value === "" || value === null || value === undefined) return total;
        const amount = Number(value);
        if (!Number.isFinite(amount)) fail("LIQUIDATION_POSITION_HISTORY_AMOUNT_INVALID");
        return total + amount;
      }, 0);
      for (const row of [...liquidationRows, ...adlRows]) {
        if (row?.instId !== instrumentId || typeof row.uTime !== "string" ||
            !/^\d{13}$/.test(row.uTime)) fail("LIQUIDATION_POSITION_HISTORY_INVALID");
      }
      positionHistoryEvidence[instrumentId] = Object.freeze({
        liquidationPositionCount: liquidationRows.length,
        liquidationPenaltyUsdt: sum(liquidationRows, "liqPenalty"),
        adlPositionCount: adlRows.length,
        adlRealizedPnlUsdt: sum(adlRows, "realizedPnl"),
        status: "POSITION_HISTORY_OBSERVED_NOT_BILL_RECONCILED"
      });
    }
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
    accountBillsHistoryScope: "OKX_ACCOUNT_BILLS_ARCHIVE_LAST_3_MONTHS",
    accountBillsCompletenessScope: "PAGINATION_COMPLETE_WITHIN_EXCHANGE_ENDPOINT_RETENTION_ONLY",
    matchedCount: matches.length,
    feeComponentMatchCount: feeComponentMatches.length,
    pnlComponentMatchCount: pnlComponentMatches.length,
    interestComponentMatchCount: interestComponentMatches.length,
    interestComponentMatches: Object.freeze(interestComponentMatches),
    interestReconciliationStatus: "RAW_BILL_FIELD_COVERAGE_ONLY_NOT_INDEPENDENT_SOURCE_RECONCILIATION",
    feeComponentMatches: Object.freeze(feeComponentMatches),
    pnlComponentMatches: Object.freeze(pnlComponentMatches),
    matchedByClassification: Object.freeze(matchedByClass),
    positionHistoryEvidence: Object.freeze(positionHistoryEvidence),
    unresolvedCount: unresolved.length,
    matches: Object.freeze(matches),
    unresolved: Object.freeze(unresolved),
    limitations: Object.freeze([
      "Matches recognized bill categories by instrument and exchange bill ID; for fills, independently compares fee, fill PnL, trade ID and order ID when supplied by both endpoints.",
      "The account bills archive endpoint exposes only the last three months; a complete pagination checkpoint means complete only within that endpoint window, not full account history since account creation.",
      "A source-reference match does not prove exchange retention-window completeness or account-wide balance accounting.",
      "Liquidation and ADL bills are matched to fill source references where possible; position-history type 3/4 liquidation penalties and type 5/6 ADL realized PnL are surfaced as separate aggregate evidence, not treated as a one-to-one bill reconciliation. Interest is checked only for raw account-bill field/classification coverage; no independent Futures/SWAP accrued-interest source is claimed. Transfers, margin movements, fee adjustments and unknown categories still require independent review.",
      "This diagnostic is never realized PnL and never authorizes Risk Engine proposals."
    ])
  });
}
