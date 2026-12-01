import test from "node:test";
import assert from "node:assert/strict";
import {createOkxDemoPositionSnapshotProvider} from "../src/okx-demo-position-snapshot-provider.js";
import {evaluateFuturesProposal,DEFAULT_FUTURES_POLICY} from "../src/futures-risk-engine.js";

const now=1800000000000;
const position={instType:"SWAP",instId:"BTC-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",posSide:"long",pos:"0.01",lever:"2",margin:"5",liqPx:"57000",avgPx:"60000",markPx:"61000"};
const accountPositionRisk={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{ts:String(now-1000),balData:[{ccy:"USDT",eq:"48.5"}],posData:[{...position}]}]};
const detailedPositions={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{...position}]};
const accountConfig={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{acctLv:"2",posMode:"long_short_mode"}]};
const leverage={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"long",lever:"2"}]};
const instrument={instrumentId:"BTC-USDT-SWAP",contractType:"linear",settlementCurrency:"USDT",contractValue:0.01};
const snapshot={instrumentId:"BTC-USDT-SWAP",markPrice:61000,marketDataTimestamp:now-500,source:"OKX_PUBLIC_REST",authenticated:false};
function clients(overrides={}){
 const calls=[];
 const accountClient={
  getAccountPositionRisk:async()=>accountPositionRisk,getPositions:async()=>detailedPositions,
  getAccountConfig:async()=>accountConfig,getLeverageInfo:async id=>{calls.push("lev:"+id);return leverage},
  ...overrides.accountClient
 };
 const publicClient={
  getInstrument:async id=>{calls.push("instrument:"+id);return instrument},
  getMarketSnapshot:async id=>{calls.push("market:"+id);return snapshot},
  ...overrides.publicClient
 };
 return {accountClient,publicClient,calls};
}
test("builds fresh read-only position state without fabricating strategy-loss metrics",async()=>{
 const c=clients();
 const provider=createOkxDemoPositionSnapshotProvider({mode:"demo",...c,clock:()=>now});
 const state=await provider();
 assert.equal(state.mode,"demo");
 assert.equal(state.source,"OKX_DEMO_RECONCILIATION");
 assert.equal(state.readOnly,true);
 assert.equal(state.purpose,"RECONCILIATION_ONLY");
 assert.equal(state.riskEngineEligible,false);
 assert.equal(state.accountSnapshotTimestamp,now-1000);
 assert.equal(state.positionRisk[0].contracts,0.01);
 assert.equal(state.positionRisk[0].side,"long");
 assert.ok(state.openPositions[0].notionalUsdt>0);
 assert.equal("dailyRealizedLossUsdt" in state,false);
 assert.deepEqual(c.calls.sort(),["instrument:BTC-USDT-SWAP","lev:BTC-USDT-SWAP","market:BTC-USDT-SWAP"]);
 const proposal={instrumentId:"BTC-USDT-SWAP",side:"long",orderType:"limit",marginMode:"isolated",
  leverage:2,contracts:0.0001,contractValue:1,entryPrice:60000,markPrice:60000,
  stopLossPrice:59000,takeProfitPrice:63000,liquidationPrice:57000,marketDataTimestamp:now};
 assert.equal(evaluateFuturesProposal(proposal,state,DEFAULT_FUTURES_POLICY,now).reasons[0],"STRATEGY_RISK_METRICS_REQUIRED");
});
test("empty account has no per-instrument requests",async()=>{
 const c=clients({accountClient:{
  getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],posData:[]}]}),
  getPositions:async()=>({...detailedPositions,data:[]})
 }});
 const provider=createOkxDemoPositionSnapshotProvider({mode:"demo",...c,clock:()=>now});
 const state=await provider();
 assert.equal(state.positionRisk.length,0);
 assert.deepEqual(c.calls,[]);
});
test("rejects mismatched and stale account snapshots",async()=>{
 const mismatch=clients({accountClient:{getPositions:async()=>({...detailedPositions,data:[{...position,pos:"0.02"}]})}});
 const p1=createOkxDemoPositionSnapshotProvider({mode:"demo",...mismatch,clock:()=>now});
 await assert.rejects(()=>p1(),/ACCOUNT_POSITION_SNAPSHOT_MISMATCH/);
 const stale=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],ts:String(now-6000)}]})}});
 const p2=createOkxDemoPositionSnapshotProvider({mode:"demo",...stale,clock:()=>now});
 await assert.rejects(()=>p2(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
});
test("validates market timestamps against a clock sampled after market reads",async()=>{
 const c=clients({publicClient:{
  getMarketSnapshot:async()=>({...snapshot,marketDataTimestamp:now+500})
 }});
 let clockCalls=0;
 const provider=createOkxDemoPositionSnapshotProvider({mode:"demo",...c,
  clock:()=>clockCalls++===0?now:now+1000});
 const state=await provider();
 assert.equal(state.mode,"demo");
 assert.equal(clockCalls,2);
});

test("rechecks account snapshot freshness after slow market reads",async()=>{
 const c=clients();
 let clockCalls=0;
 const provider=createOkxDemoPositionSnapshotProvider({mode:"demo",...c,
  clock:()=>clockCalls++===0?now:now+6000});
 await assert.rejects(()=>provider(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
 assert.equal(clockCalls,2);
});

test("rejects Live mode and unsupported leverage state",async()=>{
 const c=clients();
 assert.throws(()=>createOkxDemoPositionSnapshotProvider({mode:"live",...c}),/DEMO_MODE_REQUIRED/);
 const bad=clients({accountClient:{getLeverageInfo:async()=>({...leverage,data:[{...leverage.data[0],lever:"5"}]})}});
 const provider=createOkxDemoPositionSnapshotProvider({mode:"demo",...bad,clock:()=>now,maxLeverage:2});
 await assert.rejects(()=>provider(),/OKX_DEMO_RISK_STATE_INVALID|LEVERAGE_CONFIGURATION_MISMATCH/);
});
