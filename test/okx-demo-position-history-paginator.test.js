import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoPositionHistoryPages } from "../src/okx-demo-position-history-paginator.js";

const SOURCE="OKX_DEMO_PRIVATE_REST";
const row=(posId,uTime,overrides={})=>({
  instType:"SWAP",instId:"BTC-USDT-SWAP",mgnMode:"isolated",posId,
  uTime:String(uTime),realizedPnl:"0",pnl:"0",fee:"0",fundingFee:"0",liqPenalty:"0",...overrides
});
const tagged=data=>({source:SOURCE,mode:"demo",readOnly:true,data});

test("paginates by uTime, keeps same-timestamp records together and reports complete",async()=>{
  const calls=[];
  const pages=[
    [row("p1",1800000000000),row("p2",1800000000000)],
    [row("p3",1799999990000)]
  ];
  const accountClient={getPositionsHistory:async args=>{calls.push(args);return tagged(pages.shift()??[]);}};
  const result=await collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",accountClient,limit:2,maxPages:5
  });
  assert.equal(result.complete,true);
  assert.equal(result.records.length,3);
  assert.equal(result.oldestUpdateTime,"1799999990000");
  assert.deepEqual(calls.map(x=>x.after),[undefined,"1800000000000"]);
});

test("returns resumable cursor when bounded page budget is exhausted",async()=>{
  const calls=[];
  const accountClient={getPositionsHistory:async args=>{
    calls.push(args);
    const n=calls.length;
    return tagged([row("p"+n,1800000000000-n*1000),row("q"+n,1800000000000-n*1000)]);
  }};
  const result=await collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",accountClient,limit:2,maxPages:1
  });
  assert.equal(result.complete,false);
  assert.equal(result.nextAfter,"1799999999000");
  assert.equal(result.pagesFetched,1);
});

test("accepts empty history as complete",async()=>{
  const result=await collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",
    accountClient:{getPositionsHistory:async()=>tagged([])}
  });
  assert.equal(result.complete,true);
  assert.deepEqual(result.records,[]);
});

test("rejects untrusted pages, unsupported instruments, malformed order and duplicate positions",async()=>{
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"live",instId:"BTC-USDT-SWAP",accountClient:{getPositionsHistory:async()=>tagged([])}
  }),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"DOGE-USDT-SWAP",accountClient:{getPositionsHistory:async()=>tagged([])}
  }),/INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",accountClient:{getPositionsHistory:async()=>({data:[]})}
  }),/POSITION_HISTORY_ENVELOPE_INVALID/);
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",
    accountClient:{getPositionsHistory:async()=>tagged([row("p1",1800000000000),row("p2",1800000001000)])}
  }),/POSITION_HISTORY_NOT_NEWEST_FIRST/);
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",
    accountClient:{getPositionsHistory:async()=>tagged([row("p1",1800000000000),row("p1",1799999999000)])}
  }),/POSITION_HISTORY_DUPLICATE_POSITION_ID/);
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",
    accountClient:{getPositionsHistory:async()=>tagged([row("p1",1800000000000,{mgnMode:"cross"})])}
  }),/POSITION_HISTORY_RECORD_INVALID/);
});

test("rejects a non-advancing cursor across pages",async()=>{
  let calls=0;
  const accountClient={getPositionsHistory:async()=>tagged(
    ++calls===1?[row("p1",1800000000000),row("p2",1799999999000)]
      :[row("p3",1799999999000),row("p4",1799999998000)]
  )};
  await assert.rejects(()=>collectOkxDemoPositionHistoryPages({
    mode:"demo",instId:"BTC-USDT-SWAP",accountClient,limit:2,maxPages:2
  }),/POSITION_HISTORY_CURSOR_DID_NOT_ADVANCE/);
});
