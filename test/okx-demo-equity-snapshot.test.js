import test from "node:test";
import assert from "node:assert/strict";
import { syncOkxDemoEquitySnapshot } from "../src/okx-demo-equity-snapshot.js";

const now=1800000000000;
const response=(overrides={})=>({
  source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,
  data:[{ts:String(now-1000),balData:[{ccy:"BTC",eq:"1"},{ccy:"USDT",eq:"48.5"}],posData:[],...overrides}]
});

test("records USDT equity from the timestamped account-position snapshot, not totalEq",async()=>{
  let event;
  const result=await syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({totalEq:"999999"})},
    ledger:{appendEquitySnapshot:value=>{event=value;return {appended:true};}},
    clock:()=>now,maxAgeMs:5000
  });
  assert.deepEqual(result,{appended:true});
  assert.equal(event.equityUsdt,48.5);
  assert.equal(event.occurredAt,now-1000);
  assert.equal(event.source,"okx_demo_account_position_risk");
  assert.equal(event.sourceRef,String(now-1000));
  assert.equal(event.details.accountingField,"balData.USDT.eq");
  assert.equal(event.details.totalEqIgnored,true);
});

test("fails closed for Live, untrusted, stale and malformed account snapshots",async()=>{
  const ledger={appendEquitySnapshot(){}};
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"live",accountClient:{getAccountPositionRisk:async()=>response()},ledger,clock:()=>now
  }),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>({...response(),mode:"live"})},ledger,clock:()=>now
  }),/UNTRUSTED_EQUITY_SNAPSHOT/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({ts:String(now-6000)})},ledger,clock:()=>now,maxAgeMs:5000
  }),/EQUITY_SNAPSHOT_STALE/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({balData:[{ccy:"USDT",eq:"NaN"}]})},ledger,clock:()=>now
  }),/USDT_EQUITY_INVALID/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({balData:[]})},ledger,clock:()=>now
  }),/USDT_EQUITY_MISSING_OR_AMBIGUOUS/);
});

test("requires a durable equity ledger and valid clock configuration",async()=>{
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response()},ledger:{},clock:()=>now
  }),/EQUITY_SNAPSHOT_DEPENDENCIES_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response()},
    ledger:{appendEquitySnapshot(){}},clock:()=>now,maxAgeMs:-1
  }),/INVALID_EQUITY_SNAPSHOT_CONFIGURATION/);
});
