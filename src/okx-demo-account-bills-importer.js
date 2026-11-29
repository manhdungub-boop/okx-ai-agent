const SOURCE="OKX_DEMO_PRIVATE_REST";
const STREAM="okx_demo_account_bills:USDT";
function fail(code){throw new Error(code);}
function validateRows(rows,after,limit){
  if(!Array.isArray(rows)||rows.length>limit)fail("ACCOUNT_BILLS_PAGE_INVALID");
  let previous;const seen=new Set();
  for(const row of rows){
    if(!row||row.ccy!=="USDT"||typeof row.billId!=="string"||!/^[0-9]{1,24}$/.test(row.billId)||
       typeof row.ts!=="string"||!/^\\d{13}$/.test(row.ts)||
       typeof row.type!=="string"||!/^\\d+$/.test(row.type)||
       typeof row.subType!=="string"||!/^\\d+$/.test(row.subType)||
       typeof row.balChg!=="string"||!row.balChg.trim()||!Number.isFinite(Number(row.balChg)))
      fail("ACCOUNT_BILL_RECORD_INVALID");
    const id=BigInt(row.billId);
    if(seen.has(row.billId)||(previous!==undefined&&id>=previous))fail("ACCOUNT_BILLS_NOT_NEWEST_FIRST");
    if(after!==undefined&&id>=BigInt(after))fail("ACCOUNT_BILLS_CURSOR_DID_NOT_ADVANCE");
    seen.add(row.billId);previous=id;
  }
}
export async function syncOkxDemoAccountBills({
  mode,accountClient,ledger,clock=()=>Date.now(),limit=100,maxPagesPerRun=5
}={}){
  if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
  if(!accountClient||typeof accountClient.getAccountBillsHistory!=="function"||!ledger||
     typeof ledger.beginIncrementalRefresh!=="function"||typeof ledger.getIncrementalRefreshState!=="function"||
     typeof ledger.commitIncrementalAccountBillsPage!=="function")fail("ACCOUNT_BILLS_INCREMENTAL_DEPENDENCIES_REQUIRED");
  if(typeof clock!=="function")fail("INVALID_ACCOUNT_BILLS_IMPORT_CLOCK");
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
  if(!Number.isSafeInteger(maxPagesPerRun)||maxPagesPerRun<1||maxPagesPerRun>100)fail("INVALID_ACCOUNT_BILLS_PAGE_BUDGET");
  ledger.beginIncrementalRefresh(STREAM,clock());
  let pagesThisRun=0;
  while(pagesThisRun<maxPagesPerRun){
    const state=ledger.getIncrementalRefreshState(STREAM);
    if(state.status!=="RUNNING")break;
    const after=state.inProgressAfterBillId??undefined;
    const response=await accountClient.getAccountBillsHistory({after,limit});
    if(!response||response.source!==SOURCE||response.mode!=="demo"||response.readOnly!==true||!Array.isArray(response.data))
      fail("ACCOUNT_BILLS_ENVELOPE_INVALID");
    const rows=response.data;
    validateRows(rows,after,limit);
    const targetIndex=rows.findIndex(row=>row.billId===state.targetHighWaterBillId);
    const scanned=targetIndex>=0?rows.slice(0,targetIndex+1):rows;
    const status=targetIndex>=0?"COMPLETE":(rows.length<limit?"HISTORY_GAP":"RUNNING");
    ledger.commitIncrementalAccountBillsPage({
      streamKey:STREAM,records:scanned,cursorBillId:scanned.at(-1)?.billId??null,status,committedAt:clock()
    });
    pagesThisRun++;
    if(status!=="RUNNING")break;
  }
  const state=ledger.getIncrementalRefreshState(STREAM);
  return Object.freeze({mode:"demo",readOnly:true,orderExecution:false,streamKey:STREAM,
    pagesThisRun,status:state.status,complete:state.status==="COMPLETE",
    cursorBillId:state.inProgressAfterBillId,lastSuccessfulHighWaterBillId:state.lastSuccessfulHighWaterBillId,
    pagesCommitted:state.pagesCommitted,rowsCommitted:state.rowsCommitted});
}
