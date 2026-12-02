const SOURCE = "OKX_DEMO_PRIVATE_REST";
const STREAM = "okx_demo_account_bills:USDT";
function fail(code) { throw new Error(code); }

/**
 * Imports every USDT account-bill page into its own raw append-only ledger.
 * It deliberately does not normalize bills into realized PnL or Risk Engine data.
 */
export async function syncOkxDemoAccountBills({
  mode, accountClient, ledger, clock = () => Date.now(),
  limit = 100, maxPagesPerRun = 5
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!accountClient || typeof accountClient.getAccountBillsHistory !== "function" ||
      !ledger || typeof ledger.getAccountBillsCheckpoint !== "function" ||
      typeof ledger.commitAccountBillsImportPage !== "function") {
    fail("ACCOUNT_BILLS_IMPORT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function") fail("INVALID_ACCOUNT_BILLS_IMPORT_CLOCK");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPagesPerRun) || maxPagesPerRun < 1 || maxPagesPerRun > 100) {
    fail("INVALID_ACCOUNT_BILLS_PAGE_BUDGET");
  }
  let checkpoint = ledger.getAccountBillsCheckpoint(STREAM);
  if (checkpoint?.complete) {
    return Object.freeze({
      mode: "demo", readOnly: true, orderExecution: false, streamKey: STREAM,
      skipped: true, reason: "ALREADY_COMPLETE", complete: true,
      pagesThisRun: 0, rowsThisRun: 0, cursorBillId: checkpoint.cursorBillId
    });
  }
  let pagesThisRun = 0;
  let rowsThisRun = 0;
  while (pagesThisRun < maxPagesPerRun) {
    checkpoint = ledger.getAccountBillsCheckpoint(STREAM);
    if (checkpoint?.complete) break;
    const after = checkpoint?.cursorBillId ?? undefined;
    const response = await accountClient.getAccountBillsHistory({
      after, limit
    });
    if (!response || response.source !== SOURCE || response.mode !== "demo" ||
        response.readOnly !== true || !Array.isArray(response.data) ||
        response.data.length > limit) {
      fail("ACCOUNT_BILLS_ENVELOPE_INVALID");
    }
    const rows = response.data;
    let previousId;
    const ids = new Set();
    for (const row of rows) {
      if (!row || row.ccy !== "USDT" ||
          typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
          typeof row.ts !== "string" || !/^\d{13}$/.test(row.ts) ||
          typeof row.type !== "string" || !/^\d+$/.test(row.type) ||
          typeof row.subType !== "string" || !/^\d+$/.test(row.subType) ||
          typeof row.balChg !== "string" || !row.balChg.trim() ||
          !Number.isFinite(Number(row.balChg))) {
        fail("ACCOUNT_BILL_RECORD_INVALID");
      }
      const id = BigInt(row.billId);
      if (ids.has(row.billId)) fail("ACCOUNT_BILLS_DUPLICATE_BILL");
      if (previousId !== undefined && id >= previousId) fail("ACCOUNT_BILLS_NOT_NEWEST_FIRST");
      if (after !== undefined && id >= BigInt(after)) fail("ACCOUNT_BILLS_CURSOR_DID_NOT_ADVANCE");
      ids.add(row.billId);
      previousId = id;
    }
    const cursorBillId = rows.length ? rows[rows.length - 1].billId : (checkpoint?.cursorBillId ?? null);
    const complete = rows.length < limit;
    const committedAt = clock();
    if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_ACCOUNT_BILLS_IMPORT_CLOCK");
    const committed = ledger.commitAccountBillsImportPage({
      streamKey: STREAM, records: rows, cursorBillId, complete, committedAt
    });
    pagesThisRun += 1;
    rowsThisRun += committed.appended;
    if (complete) break;
  }

  const finalCheckpoint = ledger.getAccountBillsCheckpoint(STREAM);
  return Object.freeze({
    mode: "demo", readOnly: true, orderExecution: false, streamKey: STREAM,
    skipped: false, pagesThisRun, rowsThisRun,
    complete: finalCheckpoint?.complete === true,
    cursorBillId: finalCheckpoint?.cursorBillId ?? null,
    pagesCommitted: finalCheckpoint?.pagesCommitted ?? 0,
    rowsCommitted: finalCheckpoint?.rowsCommitted ?? 0
  });
}

export async function syncOkxDemoAccountBillsIncremental({mode,accountClient,ledger,clock=()=>Date.now(),limit=100,maxPagesPerRun=5}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!accountClient||typeof accountClient.getAccountBillsHistory!=="function"||!ledger||typeof ledger.beginIncrementalRefresh!=="function"||typeof ledger.getIncrementalRefreshState!=="function"||typeof ledger.commitIncrementalAccountBillsPage!=="function")fail("ACCOUNT_BILLS_INCREMENTAL_DEPENDENCIES_REQUIRED");
 if(typeof clock!=="function"||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxPagesPerRun)||maxPagesPerRun<1||maxPagesPerRun>100)fail("INVALID_ACCOUNT_BILLS_INCREMENTAL_CONFIGURATION");
 await ledger.beginIncrementalRefresh(STREAM,clock());let pagesThisRun=0;
 while(pagesThisRun<maxPagesPerRun){const state=await ledger.getIncrementalRefreshState(STREAM);if(state.status!=="RUNNING")break;
  const after=state.inProgressAfterBillId??undefined,response=await accountClient.getAccountBillsHistory({after,limit});
  if(!response||response.source!==SOURCE||response.mode!=="demo"||response.readOnly!==true||!Array.isArray(response.data)||response.data.length>limit)fail("ACCOUNT_BILLS_ENVELOPE_INVALID");
  const rows=response.data;let prior;const seen=new Set();
  for(const row of rows){if(!row||row.ccy!=="USDT"||typeof row.billId!=="string"||!/^\d{1,24}$/.test(row.billId)||typeof row.ts!=="string"||!/^\d{13}$/.test(row.ts)||typeof row.type!=="string"||!/^\d+$/.test(row.type)||typeof row.subType!=="string"||!/^\d+$/.test(row.subType)||typeof row.balChg!=="string"||!row.balChg.trim()||!Number.isFinite(Number(row.balChg)))fail("ACCOUNT_BILL_RECORD_INVALID");
   const id=BigInt(row.billId);if(seen.has(row.billId)||(prior!==undefined&&id>=prior))fail("ACCOUNT_BILLS_NOT_NEWEST_FIRST");if(after!==undefined&&id>=BigInt(after))fail("ACCOUNT_BILLS_CURSOR_DID_NOT_ADVANCE");seen.add(row.billId);prior=id;}
  const targetIndex=rows.findIndex(row=>row.billId===state.targetHighWaterBillId),scanned=targetIndex>=0?rows.slice(0,targetIndex+1):rows;
  const status=targetIndex>=0?"COMPLETE":rows.length<limit?"HISTORY_GAP":"RUNNING";
  await ledger.commitIncrementalAccountBillsPage({streamKey:STREAM,records:scanned,cursorBillId:scanned.at(-1)?.billId??null,status,committedAt:clock()});
  pagesThisRun++;if(status!=="RUNNING")break;
 }
 const state=await ledger.getIncrementalRefreshState(STREAM);
 return Object.freeze({mode:"demo",readOnly:true,orderExecution:false,streamKey:STREAM,pagesThisRun,status:state.status,complete:state.status==="COMPLETE",cursorBillId:state.inProgressAfterBillId,lastSuccessfulHighWaterBillId:state.lastSuccessfulHighWaterBillId,pagesCommitted:state.pagesCommitted,rowsCommitted:state.rowsCommitted});
}
