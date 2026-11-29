import test from "node:test";
import assert from "node:assert/strict";
import { syncOkxDemoPositionsHistoryUpdates } from "../src/okx-demo-position-history-refresh.js";

const row=(posId,uTime,instId="BTC-USDT-SWAP",pnl="0")=>({
 instType:"SWAP",instId,mgnMode:"isolated",posId,uTime:String(uTime),
 type:"1",realizedPnl:pnl,pnl,fee:"0",fundingFee:"0",liqPenalty:"0"
});
const tagged=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
function ledger(highWater="1800000000000"){
 const state={highWaterUTime:null,pagesCommitted:0,rowsCommitted:0};
 const baseline={complete:true};
 const versions=new Map();
 return {
  getPositionsHistoryCheckpoint:()=>baseline,
  getPositionsHistoryHighWater:()=>highWater,
  getPositionsHistoryRefreshState:()=>state.highWaterUTime?state:null,
  commitPositionsHistoryRefreshPage:({streamKey,records,committedAt})=>{
   let appended=0,duplicates=0;
   for(const r of records){
    const key=r.posId+":"+r.uTime,raw=JSON.stringify(r);
    if(versions.has(key)){if(versions.get(key)!==raw)throw new Error("POSITIONS_HISTORY_VERSION_COLLISION");duplicates++;}
    else{versions.set(key,raw);appended++;}
   }
   state.highWaterUTime=String(Math.max(Number(state.highWaterUTime??highWater),...records.map(x=>Number(x.uTime))));
   state.pagesCommitted++;state.rowsCommitted+=appended;
   return {appended,duplicates};
  },
  versions,state
 };
}
test("refreshes newly updated positions and stops at prior high-water timestamp",async()=>{
 const db=ledger(),calls=[];
 const pages=[
  [row("p1",1800000003000,"BTC-USDT-SWAP","2"),row("p2",1800000002000)],
  [row("p3",1800000001000),row("p4",1800000000000),row("old",1799999999000)]
 ];
 const accountClient={getPositionsHistory:async args=>{calls.push(args);return tagged(pages.shift());}};
 const result=await syncOkxDemoPositionsHistoryUpdates({
  mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:2,maxPagesPerRun:5,clock:()=>99
 });
 assert.equal(result.reachedHighWater,true);
 assert.equal(result.versionsAppended,4);
 assert.equal(result.complete,true);
 assert.deepEqual(calls.map(x=>x.after),[undefined,"1800000002000"]);
 assert.equal(db.versions.size,4);
});

test("retries are idempotent and do not create duplicate position versions",async()=>{
 const db=ledger(),data=[row("p1",1800000001000),row("p2",1800000000000)];
 const accountClient={getPositionsHistory:async()=>tagged(data)};
 const args={mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:2,clock:()=>100};
 const first=await syncOkxDemoPositionsHistoryUpdates(args);
 const second=await syncOkxDemoPositionsHistoryUpdates(args);
 assert.equal(first.versionsAppended,2);
 assert.equal(second.versionsAppended,0);
 assert.equal(second.duplicates,1);
});

test("fails closed without completed baseline or with invalid response",async()=>{
 const db=ledger();
 await assert.rejects(()=>syncOkxDemoPositionsHistoryUpdates({
  mode:"live",instId:"BTC-USDT-SWAP"
 }),/DEMO_MODE_REQUIRED/);
 const noBaseline={...db,getPositionsHistoryCheckpoint:()=>({complete:false})};
 await assert.rejects(()=>syncOkxDemoPositionsHistoryUpdates({
  mode:"demo",instId:"BTC-USDT-SWAP",accountClient:{getPositionsHistory:async()=>({data:[]})},ledger:noBaseline
 }),/POSITIONS_HISTORY_BASELINE_INCOMPLETE/);
 const incomplete={...db,getPositionsHistoryCheckpoint:()=>({complete:true})};
 await assert.rejects(()=>syncOkxDemoPositionsHistoryUpdates({
  mode:"demo",instId:"BTC-USDT-SWAP",accountClient:{getPositionsHistory:async()=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[row("x","bad")]})},ledger:incomplete
 }),/POSITION_HISTORY_RECORD_INVALID/);
});

test("does not mark refresh complete when retained history ends before prior high-water",async()=>{
 const db=ledger("1800000000000");
 const accountClient={getPositionsHistory:async()=>tagged([
  row("recent-1",1800000003000),row("recent-2",1800000002000)
 ])};
 const result=await syncOkxDemoPositionsHistoryUpdates({
  mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",
  limit:3,maxPagesPerRun:5,clock:()=>101
 });
 assert.equal(result.reachedHighWater,false);
 assert.equal(result.endpointExhausted,true);
 assert.equal(result.historyGap,true);
 assert.equal(result.complete,false);
 assert.equal(result.status,"HISTORY_GAP");
 assert.equal(result.continuationRequired,false);
});

test("keeps a bounded multi-page refresh incomplete when its page budget is exhausted",async()=>{
 const db=ledger("1800000000000");
 const pages=[
  [row("p1",1800000004000),row("p2",1800000003000)],
  [row("p3",1800000002000),row("p4",1800000001000)]
 ];
 const accountClient={getPositionsHistory:async()=>tagged(pages.shift())};
 const result=await syncOkxDemoPositionsHistoryUpdates({
  mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",
  limit:2,maxPagesPerRun:2,clock:()=>102
 });
 assert.equal(result.reachedHighWater,false);
 assert.equal(result.endpointExhausted,false);
 assert.equal(result.historyGap,false);
 assert.equal(result.complete,false);
 assert.equal(result.status,"CONTINUATION_REQUIRED");
 assert.equal(result.continuationRequired,true);
});
