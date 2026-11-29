import { normalizeOkxDemoFill, normalizeOkxDemoFundingBill } from "./okx-demo-pnl-normalizer.js";

const INSTRUMENTS=["BTC-USDT-SWAP","ETH-USDT-SWAP"];
const SOURCE="OKX_DEMO_PRIVATE_REST";
function fail(code){throw new Error(code);}
function validatePage(rows,instId,after){
  if(!Array.isArray(rows)||rows.length>100)fail("INCREMENTAL_HISTORY_PAGE_INVALID");
  let previous;
  const seen=new Set();
  for(const row of rows){
    if(!row||row.instId!==instId||typeof row.billId!=="string"||!/^[0-9]{1,24}$/.test(row.billId))fail("INCREMENTAL_HISTORY_ROW_INVALID");
    const id=BigInt(row.billId);
    if(seen.has(row.billId)||(previous!==undefined&&id>=previous))fail("INCREMENTAL_HISTORY_ORDER_INVALID");
    if(after!==undefined&&id>=BigInt(after))fail("INCREMENTAL_HISTORY_CURSOR_NOT_ADVANCING");
    seen.add(row.billId);previous=id;
  }
}
export async function syncOkxDemoPnlHistory({
  mode,accountClient,ledger,clock=()=>Date.now(),limit=100,maxPagesPerStream=2
}={}){
  if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
  if(!accountClient||!ledger||typeof ledger.beginIncrementalRefresh!=="function"||
     typeof ledger.getIncrementalRefreshState!=="function"||
     typeof ledger.commitIncrementalPnlRefreshPage!=="function")fail("INCREMENTAL_IMPORT_DEPENDENCIES_REQUIRED");
  if(typeof clock!=="function")fail("INVALID_IMPORT_CLOCK");
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
  if(!Number.isSafeInteger(maxPagesPerStream)||maxPagesPerStream<1||maxPagesPerStream>20)fail("INVALID_IMPORT_PAGE_BUDGET");
  const results=[];
  for(const kind of ["fills","funding"]){
    const fetchName=kind==="fills"?"getFillsHistory":"getFundingBillsHistory";
    const normalize=kind==="fills"?normalizeOkxDemoFill:normalizeOkxDemoFundingBill;
    if(typeof accountClient[fetchName]!=="function")fail("OKX_DEMO_HISTORY_METHOD_REQUIRED");
    for(const instId of INSTRUMENTS){
      const streamKey=`okx_demo_${kind}:${instId}`;
      ledger.beginIncrementalRefresh(streamKey,clock());
      let pagesThisRun=0;
      while(pagesThisRun<maxPagesPerStream){
        const state=ledger.getIncrementalRefreshState(streamKey);
        if(state.status!=="RUNNING")break;
        const after=state.inProgressAfterBillId??undefined;
        const tagged=await accountClient[fetchName]({instId,after,limit});
        if(!tagged||tagged.source!==SOURCE||tagged.mode!=="demo"||tagged.readOnly!==true||!Array.isArray(tagged.data))
          fail("OKX_DEMO_HISTORY_ENVELOPE_INVALID");
        const rows=tagged.data;
        validatePage(rows,instId,after);
        const targetIndex=rows.findIndex(row=>row.billId===state.targetHighWaterBillId);
        const scanned=targetIndex>=0?rows.slice(0,targetIndex+1):rows;
        const status=targetIndex>=0?"COMPLETE":(rows.length<limit?"HISTORY_GAP":"RUNNING");
        const events=scanned.filter(row=>kind!=="funding"||["173","174"].includes(row.subType)).map(normalize);
        const cursorBillId=scanned.at(-1)?.billId??null;
        ledger.commitIncrementalPnlRefreshPage({
          streamKey,records:scanned,events,cursorBillId,status,committedAt:clock()
        });
        pagesThisRun++;
        if(status!=="RUNNING")break;
      }
      const state=ledger.getIncrementalRefreshState(streamKey);
      results.push(Object.freeze({streamKey,status:state.status,pagesThisRun,
        cursorBillId:state.inProgressAfterBillId,lastSuccessfulHighWaterBillId:state.lastSuccessfulHighWaterBillId,
        pagesCommitted:state.pagesCommitted,rowsCommitted:state.rowsCommitted}));
    }
  }
  return Object.freeze({mode:"demo",readOnly:true,orderExecution:false,streams:Object.freeze(results),
    complete:results.length===4&&results.every(x=>x.status==="COMPLETE")});
}
