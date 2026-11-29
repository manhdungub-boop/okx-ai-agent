function fail(code) { throw new Error(code); }
function numericString(value, code) {
  if (typeof value !== "string" || !value.trim()) fail(code);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail(code);
  return parsed;
}
function extractCashBalance(snapshot, label) {
  if (!snapshot || snapshot.source !== "OKX_DEMO_PRIVATE_REST" ||
      snapshot.mode !== "demo" || snapshot.readOnly !== true ||
      !Array.isArray(snapshot.data) || snapshot.data.length !== 1 ||
      !Array.isArray(snapshot.data[0]?.details)) {
    fail("UNTRUSTED_BALANCE_SNAPSHOT");
  }
  const rows = snapshot.data[0].details.filter(row => row && row.ccy === "USDT");
  if (rows.length !== 1) fail("USDT_CASH_BALANCE_MISSING_OR_AMBIGUOUS");
  const row = rows[0];
  if (typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime)) {
    fail("USDT_CASH_BALANCE_TIMESTAMP_INVALID");
  }
  const timestamp = Number(row.uTime);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    fail("USDT_CASH_BALANCE_TIMESTAMP_INVALID");
  }
  return Object.freeze({
    label, timestamp, cashBalUsdt: numericString(row.cashBal, "USDT_CASH_BALANCE_INVALID")
  });
}

/**
 * Compares account-level USDT cashBal movement with all USDT account bills.
 * This is diagnostic only: it is not realized PnL and never feeds the Risk Engine.
 */
export function reconcileOkxDemoCashBalance({
  mode, openingSnapshot, closingSnapshot, accountBills,
  accountBillsComplete, toleranceUsdt = 0.000001
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!accountBills || accountBills.source !== "OKX_DEMO_ACCOUNT_BILLS_PAGINATION" ||
      accountBills.mode !== "demo" || accountBills.readOnly !== true ||
      accountBills.currency !== "USDT" || !Array.isArray(accountBills.records)) {
    fail("UNTRUSTED_ACCOUNT_BILLS");
  }
  if (typeof accountBillsComplete !== "boolean") fail("ACCOUNT_BILLS_COMPLETENESS_REQUIRED");
  if (typeof toleranceUsdt !== "number" || !Number.isFinite(toleranceUsdt) || toleranceUsdt < 0) {
    fail("INVALID_RECONCILIATION_TOLERANCE");
  }
  const opening = extractCashBalance(openingSnapshot, "opening");
  const closing = extractCashBalance(closingSnapshot, "closing");
  if (closing.timestamp <= opening.timestamp) fail("BALANCE_SNAPSHOT_WINDOW_INVALID");

  const seen = new Set();
  const groups = new Map();
  let billsDeltaUsdt = 0;
  let billCount = 0;
  for (const row of accountBills.records) {
    if (!row || row.ccy !== "USDT" ||
        typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
        typeof row.ts !== "string" || !/^\d{13}$/.test(row.ts) ||
        typeof row.type !== "string" || !/^\d+$/.test(row.type) ||
        typeof row.subType !== "string" || !/^\d+$/.test(row.subType)) {
      fail("ACCOUNT_BILL_RECORD_INVALID");
    }
    if (seen.has(row.billId)) fail("ACCOUNT_BILLS_DUPLICATE_BILL");
    seen.add(row.billId);
    const timestamp = Number(row.ts);
    if (!Number.isSafeInteger(timestamp)) fail("ACCOUNT_BILL_TIMESTAMP_INVALID");
    if (timestamp <= opening.timestamp || timestamp > closing.timestamp) continue;

    const delta = numericString(row.balChg, "ACCOUNT_BILL_BALANCE_CHANGE_INVALID");
    const key = row.type + ":" + row.subType;
    const group = groups.get(key) ?? {
      type: row.type, subType: row.subType, count: 0, balanceChangeUsdt: 0,
      transfer: row.type === "1" && ["11", "12"].includes(row.subType)
    };
    group.count += 1;
    group.balanceChangeUsdt += delta;
    groups.set(key, group);
    billsDeltaUsdt += delta;
    billCount += 1;
  }

  const snapshotDeltaUsdt = closing.cashBalUsdt - opening.cashBalUsdt;
  const differenceUsdt = billsDeltaUsdt - snapshotDeltaUsdt;
  const matchedWithinTolerance = Math.abs(differenceUsdt) <= toleranceUsdt;
  const status = !accountBillsComplete ? "HISTORY_INCOMPLETE"
    : !matchedWithinTolerance ? "CASH_BALANCE_RECONCILIATION_GAP"
    : "ACCOUNT_BILLS_FRESHNESS_UNVERIFIED";

  return Object.freeze({
    mode: "demo", readOnly: true, riskEngineEligible: false, status,
    currency: "USDT", windowStart: opening.timestamp, windowEnd: closing.timestamp,
    openingCashBalUsdt: opening.cashBalUsdt,
    closingCashBalUsdt: closing.cashBalUsdt,
    snapshotDeltaUsdt, billsDeltaUsdt, differenceUsdt,
    matchedWithinTolerance, accountBillsFreshnessVerified:false, toleranceUsdt, billCount,
    groups: Object.freeze([...groups.values()].map(group => Object.freeze(group))),
    limitations: Object.freeze([
      "Only USDT account-level cashBal is reconciled; equity, unrealized PnL, margin valuation and USD totals are excluded.",
      "Transfer type 1 subtypes 11 and 12 are reported separately and are not trading profit.",
      "A match does not prove complete coverage beyond the endpoint's available history or exclude delayed exchange updates.",
      "This diagnostic must not be added to realized PnL or used as a Risk Engine input."
    ])
  });
}


/**
 * Reconciles two trusted snapshots directly against the durable raw-bills
 * ledger. Completeness is taken from the persisted import checkpoint, never
 * from a caller-supplied boolean.
 */
export function reconcileOkxDemoCashBalanceFromLedger({
 mode,openingSnapshot,closingSnapshot,ledger,toleranceUsdt=0.000001
}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!ledger||typeof ledger.getAccountBills!=="function"||
    typeof ledger.getAccountBillsCheckpoint!=="function")fail("ACCOUNT_BILLS_LEDGER_REQUIRED");
 const checkpoint=ledger.getAccountBillsCheckpoint("okx_demo_account_bills:USDT");
 if(!checkpoint)fail("ACCOUNT_BILLS_IMPORT_CHECKPOINT_REQUIRED");
 const records=ledger.getAccountBills().map(row=>row.raw);
 const result=reconcileOkxDemoCashBalance({
  mode,openingSnapshot,closingSnapshot,
  accountBills:{
   source:"OKX_DEMO_ACCOUNT_BILLS_PAGINATION",mode:"demo",
   readOnly:true,currency:"USDT",records
  },
  accountBillsComplete:checkpoint.complete===true,toleranceUsdt
 });
 const incrementalState=typeof ledger.getIncrementalRefreshState==="function"
  ?ledger.getIncrementalRefreshState("okx_demo_account_bills:USDT"):null;
 const freshnessVerified=checkpoint.complete===true&&incrementalState?.status==="COMPLETE";
 const verifiedStatus=result.status==="ACCOUNT_BILLS_FRESHNESS_UNVERIFIED"&&freshnessVerified
  ?"MATCHED_NOT_PROOF_OF_COMPLETENESS":result.status;

 return Object.freeze({
  ...result,
  status:verifiedStatus,
  accountBillsFreshnessVerified:freshnessVerified,
  importCheckpoint:Object.freeze({
   cursorBillId:checkpoint.cursorBillId,complete:checkpoint.complete,
   pagesCommitted:checkpoint.pagesCommitted,rowsCommitted:checkpoint.rowsCommitted,
   updatedAt:checkpoint.updatedAt
  }),
  incrementalRefreshState:incrementalState?Object.freeze({status:incrementalState.status,lastSuccessfulHighWaterBillId:incrementalState.lastSuccessfulHighWaterBillId,targetHighWaterBillId:incrementalState.targetHighWaterBillId,updatedAt:incrementalState.updatedAt}):null,
  riskEngineEligible:false
 });
}
