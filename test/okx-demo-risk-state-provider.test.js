import test from "node:test";
import assert from "node:assert/strict";
import {createOkxDemoRiskStateProvider} from "../src/okx-demo-risk-state-provider.js";
const now=1800000000000;
const balance={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{details:[{ccy:"USDT",eq:"48.5"}]}]};
const positions={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{instType:"SWAP",instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"long",pos:"0.01",lever:"2",margin:"5",liqPx:"57000",avgPx:"60000",markPx:"61000"}]};
const accountConfig={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{acctLv:"2",posMode:"long_short_mode"}]};
const leverage={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"long",lever:"2"}]};
const instrument={instrumentId:"BTC-USDT-SWAP",contractType:"linear",settlementCurrency:"USDT",contractValue:0.01};
const snapshot={instrumentId:"BTC-USDT-SWAP",markPrice:61000,marketDataTimestamp:now-500};
const metrics={dailyRealizedLossUsdt:0.1,weeklyRealizedLossUsdt:0.2,strategyDrawdownUsdt:0.3};
function clients(overrides={}){
 const calls=[];
 const accountClient={getBalance:async()=>balance,getPositions:async()=>positions,getAccountConfig:async()=>accountConfig,getLeverageInfo:async id=>{calls.push("lev:"+id);return leverage},...overrides.accountClient};
 const publicClient={getInstrument:async id=>{calls.push("instrument:"+id);return instrument},getMarketSnapshot:async id=>{calls.push("market:"+id);return snapshot},...overrides.publicClient};
 return {accountClient,publicClient,calls};
}
test("composes Demo account, public market, leverage and strategy-loss snapshots",async()=>{
 const c=clients();const provider=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 const state=await provider();assert.equal(state.equityUsdt,48.5);assert.equal(state.openPositions.length,1);assert.equal(state.dailyRealizedLossUsdt,0.1);assert.equal(state.strategyDrawdownUsdt,0.3);assert.deepEqual(c.calls.sort(),["instrument:BTC-USDT-SWAP","lev:BTC-USDT-SWAP","market:BTC-USDT-SWAP"]);
});
test("does not initialize for Live or missing strategy ledger",()=>{
 const c=clients();assert.throws(()=>createOkxDemoRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics}),/DEMO_MODE_REQUIRED/);
 assert.throws(()=>createOkxDemoRiskStateProvider({mode:"demo",...c}),/STRATEGY_RISK_LEDGER_REQUIRED/);
});
test("requires complete strategy loss and drawdown metrics",async()=>{
 const c=clients();const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>({dailyRealizedLossUsdt:0}),clock:()=>now});
 await assert.rejects(()=>p(),/STRATEGY_RISK_METRICS_INVALID/);
});
test("fails closed when account leverage differs from configured position leverage",async()=>{
 const c=clients({accountClient:{getLeverageInfo:async()=>({...leverage,data:[{...leverage.data[0],lever:"5"}]})}});
 const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p(),/LEVERAGE_CONFIGURATION_MISMATCH/);
});
test("empty account positions do not trigger per-instrument market or leverage requests",async()=>{
 const c=clients({accountClient:{getPositions:async()=>({...positions,data:[]})}});
 const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 const s=await p();assert.equal(s.openPositions.length,0);assert.deepEqual(c.calls,[]);
});
