import test from "node:test";
import assert from "node:assert/strict";
import { syncOkxDemoPositionsHistory } from "../src/okx-demo-position-history-importer.js";

const row=(posId,uTime,instId="BTC-USDT-SWAP")=>({
  instType:"SWAP",instId,mgnMode:"isolated",posId,uTime:String(uTime),
  type:"3",realizedPnl:"0",pnl:"0",fee:"0",fundingFee:"0",liqPenalty:"0"
});
const tagged=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});

function makeLedger(){
  let checkpoint=null;const records=[];const audit=[];
  return {
    getPositionsHistoryCheckpoint:()=>checkpoint,
    getPositionsHistory:()=>records,
    getPositionsHistoryCheckpointAudit:()=>audit,
    commitPositionsHistoryImportPage:({streamKey,records:page,cursorUTime,complete,committedAt})=>{
      if(checkpoint?.complete)throw new Error("POSITIONS_HISTORY_STREAM_ALREADY_COMPLETE");
      if(checkpoint?.cursorUTime&&Number(cursorUTime)<=Number(checkpoint.cursorUTime)===false)
        throw new Error("POSITIONS_HISTORY_CURSOR_NOT_ADVANCING");
      for(const item of page){if(records.some(x=>x.posId===item.posId))throw new Error("POSITIONS_HISTORY_RECORD_ALREADY_IMPORTED");}
      records.push(...page);
      checkpoint={streamKey,cursorUTime:cursorUTime??checkpoint?.cursorUTime??null,complete,
        updatedAt:committedAt,pagesCommitted:(checkpoint?.pagesCommitted??0)+1,
        rowsCommitted:(checkpoint?.rowsCommitted??0)+page.length};
      audit.push({...checkpoint,pageRows:page.length});
      return {appended:page.length,complete,cursorUTime:checkpoint.cursorUTime};
    }
  };
}

test("persists each page, resumes from uTime checkpoint and completes on short page",async()=>{
 const ledger=makeLedger(),calls=[];
 const pages=[
  [row("p1",1800000000000),row("p2",1799999999000)],
  [row("p3",1799999998000)]
 ];
 const accountClient={getPositionsHistory:async args=>{calls.push(args);return tagged(pages.shift()??[]);}};
 const first=await syncOkxDemoPositionsHistory({
  mode:"demo",instId:"BTC-USDT-SWAP",accountClient,ledger,limit:2,maxPagesPerRun:1,clock:()=>10
 });
 assert.equal(first.complete,false);
 assert.equal(first.cursorUTime,"1799999999000");
 const second=await syncOkxDemoPositionsHistory({
  mode:"demo",instId:"BTC-USDT-SWAP",accountClient,ledger,limit:2,maxPagesPerRun:2,clock:()=>20
 });
 assert.equal(second.complete,true);
 assert.equal(second.rowsCommitted,3);
 assert.deepEqual(calls.map(x=>x.after),[undefined,"1799999999000"]);
 assert.equal(ledger.getPositionsHistory().length,3);
});

test("marks complete on empty first page and skips subsequent runs",async()=>{
 const ledger=makeLedger();let calls=0;
 const accountClient={getPositionsHistory:async()=>{calls++;return tagged([]);}};
 const first=await syncOkxDemoPositionsHistory({mode:"demo",instId:"BTC-USDT-SWAP",accountClient,ledger});
 const second=await syncOkxDemoPositionsHistory({mode:"demo",instId:"BTC-USDT-SWAP",accountClient,ledger});
 assert.equal(first.complete,true);
 assert.equal(second.skipped,true);
 assert.equal(calls,1);
});

test("rejects live mode, invalid dependency, untrusted envelope, bad order and duplicate IDs",async()=>{
 const ledger=makeLedger();
 await assert.rejects(()=>syncOkxDemoPositionsHistory({mode:"live",instId:"BTC-USDT-SWAP"}),/DEMO_MODE_REQUIRED/);
 await assert.rejects(()=>syncOkxDemoPositionsHistory({mode:"demo",instId:"DOGE-USDT-SWAP"}),/INSTRUMENT_NOT_ALLOWED/);
 await assert.rejects(()=>syncOkxDemoPositionsHistory({
  mode:"demo",instId:"BTC-USDT-SWAP",ledger,accountClient:{getPositionsHistory:async()=>({data:[]})}
 }),/POSITIONS_HISTORY_ENVELOPE_INVALID/);
 for(const data of [
  [row("p1",1800000000000),row("p2",1800000001000)],
  [row("p1",1800000000000),row("p1",1799999999000)],
  [row("p1",1800000000000,"ETH-USDT-SWAP")]
 ]){
  await assert.rejects(()=>syncOkxDemoPositionsHistory({
   mode:"demo",instId:"BTC-USDT-SWAP",ledger:makeLedger(),
   accountClient:{getPositionsHistory:async()=>tagged(data)},limit:2
  }));
 }
});

test("accepts an oversized same-uTime group returned by OKX beyond requested limit",async()=>{
 const ledger=makeLedger();
 const data=[row("p1",1800000000000),row("p2",1800000000000)];
 const accountClient={getPositionsHistory:async()=>tagged(data)};
 const result=await syncOkxDemoPositionsHistory({
  mode:"demo",instId:"BTC-USDT-SWAP",accountClient,ledger,limit:1,maxPagesPerRun:1,clock:()=>30
 });
 assert.equal(result.rowsThisRun,2);
 assert.equal(result.complete,false);
 assert.equal(result.cursorUTime,"1800000000000");
});
