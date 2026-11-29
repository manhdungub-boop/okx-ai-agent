import test from "node:test";
import assert from "node:assert/strict";
import { syncOkxDemoPositionsHistoryUpdates } from "../src/okx-demo-position-history-refresh.js";

const row=(posId,uTime,instId="BTC-USDT-SWAP",pnl="0")=>({
 instType:"SWAP",instId,mgnMode:"isolated",posId,uTime:String(uTime),
 type:"1",realizedPnl:pnl,pnl,fee:"0",fundingFee:"0",liqPenalty:"0"
});
const tagged=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
function ledger(highWater="1800000000000"){
 const state={lastSuccessfulHighWaterUTime:highWater,targetHighWaterUTime:null,inProgressAfterUTime:null,
  cycleMaxUTime:null,status:"IDLE",pagesCommitted:0,rowsCommitted:0};
 const baseline={complete:true},versions=new Map();
 return {
  getPositionsHistoryCheckpoint:()=>baseline,
  getPositionsHistoryBaselineHighWater:()=>highWater,
  getPositionsHistoryHighWater:()=>String(Math.max(Number(highWater),...Array.from(versions.keys(),k=>Number(k.split(":")[1])))),
  getPositionsHistoryRefreshState:()=>({...state}),
  beginPositionsHistoryRefresh:({targetHighWaterUTime})=>{
   if(state.status==="HISTORY_GAP")throw new Error("POSITIONS_HISTORY_REFRESH_GAP_REQUIRES_OPERATOR_RECOVERY");
   if(state.status==="RUNNING"&&state.targetHighWaterUTime!==targetHighWaterUTime)throw new Error("POSITIONS_HISTORY_REFRESH_TARGET_CHANGED");
   if(state.status!=="RUNNING"){state.status="RUNNING";state.targetHighWaterUTime=targetHighWaterUTime;
    state.inProgressAfterUTime=null;state.cycleMaxUTime=null;}
   return {...state};
  },
  commitPositionsHistoryRefreshPage:({records,targetHighWaterUTime,nextAfterUTime,reachedTarget})=>{
   assert.equal(state.status,"RUNNING");assert.equal(state.targetHighWaterUTime,targetHighWaterUTime);
   if(state.inProgressAfterUTime&&Number(nextAfterUTime)>=Number(state.inProgressAfterUTime))
    throw new Error("POSITIONS_HISTORY_REFRESH_CURSOR_REGRESSION");
   let appended=0,duplicates=0;
   for(const r of records){const key=r.posId+":"+r.uTime,raw=JSON.stringify(r);
    if(versions.has(key)){if(versions.get(key)!==raw)throw new Error("POSITIONS_HISTORY_VERSION_COLLISION");duplicates++;}
    else{versions.set(key,raw);appended++;}}
   state.pagesCommitted++;state.rowsCommitted+=appended;
   state.cycleMaxUTime=String(Math.max(Number(state.cycleMaxUTime??0),...records.map(x=>Number(x.uTime)),0));
   state.inProgressAfterUTime=reachedTarget?null:nextAfterUTime;
   if(reachedTarget){state.status="COMPLETE";state.lastSuccessfulHighWaterUTime=String(Math.max(Number(state.lastSuccessfulHighWaterUTime),Number(state.cycleMaxUTime)));}
   return {appended,duplicates};
  },
  markPositionsHistoryRefreshGap:()=>{state.status="HISTORY_GAP";},
  versions,state
 };
}
test("refreshes newly updated positions and completes at the fixed prior high-water timestamp",async()=>{
 const db=ledger(),calls=[];
 const pages=[
  [row("p1",1800000003000,"BTC-USDT-SWAP","2"),row("p2",1800000002000)],
  [row("p3",1800000001000),row("p4",1800000000000),row("old",1799999999000)]
 ];
 const accountClient={getPositionsHistory:async args=>{calls.push(args);return tagged(pages.shift());}};
 const result=await syncOkxDemoPositionsHistoryUpdates({mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:2,maxPagesPerRun:5,clock:()=>99});
 assert.equal(result.reachedHighWater,true);assert.equal(result.versionsAppended,4);assert.equal(result.complete,true);
 assert.deepEqual(calls.map(x=>x.after),[undefined,"1800000002000"]);
 assert.equal(db.versions.size,4);assert.equal(db.state.status,"COMPLETE");
});
test("resumes the persisted cursor across bounded invocations without moving the cycle target",async()=>{
 const db=ledger(),calls=[];
 const pages=[
  [row("p1",1800000004000),row("p2",1800000003000)],
  [row("p3",1800000002000),row("p4",1800000001000)],
  [row("p5",1800000000000),row("old",1799999999000)]
 ];
 const accountClient={getPositionsHistory:async args=>{calls.push(args);return tagged(pages.shift());}};
 const args={mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:2,maxPagesPerRun:1,clock:()=>100};
 const first=await syncOkxDemoPositionsHistoryUpdates(args);
 assert.equal(first.status,"CONTINUATION_REQUIRED");
 assert.equal(db.state.inProgressAfterUTime,"1800000003000");
 assert.equal(db.state.targetHighWaterUTime,"1800000000000");
 const second=await syncOkxDemoPositionsHistoryUpdates(args);
 assert.equal(calls[1].after,"1800000003000");
 assert.equal(db.state.targetHighWaterUTime,"1800000000000");
 const third=await syncOkxDemoPositionsHistoryUpdates(args);
 assert.equal(calls[2].after,"1800000001000");
 assert.equal(third.complete,true);
 assert.equal(db.state.lastSuccessfulHighWaterUTime,"1800000004000");
});
test("retries are idempotent and do not create duplicate position versions",async()=>{
 const db=ledger(),data=[row("p1",1800000001000),row("p2",1800000000000)];
 const accountClient={getPositionsHistory:async()=>tagged(data)};
 const args={mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:2,clock:()=>100};
 const first=await syncOkxDemoPositionsHistoryUpdates(args);
 const second=await syncOkxDemoPositionsHistoryUpdates(args);
 assert.equal(first.versionsAppended,2);assert.equal(second.versionsAppended,0);assert.equal(second.duplicates,2);
});
test("fails closed without completed baseline or with invalid response",async()=>{
 const db=ledger();
 await assert.rejects(()=>syncOkxDemoPositionsHistoryUpdates({mode:"live",instId:"BTC-USDT-SWAP"}),/DEMO_MODE_REQUIRED/);
 const noBaseline={...db,getPositionsHistoryCheckpoint:()=>({complete:false})};
 await assert.rejects(()=>syncOkxDemoPositionsHistoryUpdates({mode:"demo",instId:"BTC-USDT-SWAP",
  accountClient:{getPositionsHistory:async()=>({data:[]})},ledger:noBaseline}),/POSITIONS_HISTORY_BASELINE_INCOMPLETE/);
 const incomplete={...db,getPositionsHistoryCheckpoint:()=>({complete:true})};
 await assert.rejects(()=>syncOkxDemoPositionsHistoryUpdates({mode:"demo",instId:"BTC-USDT-SWAP",
  accountClient:{getPositionsHistory:async()=>tagged([row("x","bad")])},ledger:incomplete}),/POSITION_HISTORY_RECORD_INVALID/);
});
test("marks retained-history exhaustion as a gap without promoting the successful watermark",async()=>{
 const db=ledger("1800000000000");
 const accountClient={getPositionsHistory:async()=>tagged([row("recent-1",1800000003000),row("recent-2",1800000002000)])};
 const result=await syncOkxDemoPositionsHistoryUpdates({mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:3,maxPagesPerRun:5,clock:()=>101});
 assert.equal(result.historyGap,true);assert.equal(result.complete,false);assert.equal(result.status,"HISTORY_GAP");
 assert.equal(db.state.lastSuccessfulHighWaterUTime,"1800000000000");
 assert.equal(db.state.status,"HISTORY_GAP");
});
test("same-uTime groups may exceed requested limit and the next page must be strictly older",async()=>{
 const db=ledger("1800000000000"),calls=[];
 const pages=[
  [row("p1",1800000001000),row("p2",1800000001000),row("p3",1800000001000)],
  [row("p4",1800000000000),row("old",1799999999000)]
 ];
 const accountClient={getPositionsHistory:async args=>{calls.push(args);return tagged(pages.shift());}};
 const result=await syncOkxDemoPositionsHistoryUpdates({mode:"demo",accountClient,ledger:db,instId:"BTC-USDT-SWAP",limit:2,maxPagesPerRun:5,clock:()=>102});
 assert.equal(result.complete,true);assert.equal(db.versions.size,4);
 assert.equal(calls[1].after,"1800000001000");
});
