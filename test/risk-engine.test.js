import test from "node:test";import assert from "node:assert/strict";import{evaluateProposal}from"../src/risk-engine.js";
const now=1800000000000,p={symbol:"BTC-USDT",side:"buy",orderType:"limit",quantity:.01,limitPrice:100,stopLossPrice:90,takeProfitPrice:120,marketDataTimestamp:now},s={equityUsdt:50,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[]};
test("valid proposal passes",()=>assert.equal(evaluateProposal(p,s,undefined,now).approved,true));
test("unsupported symbol rejected",()=>assert.equal(evaluateProposal({...p,symbol:"DOGE-USDT"},s,undefined,now).reasons[0],"SYMBOL_NOT_ALLOWED"));
test("stale data rejected",()=>assert.equal(evaluateProposal({...p,marketDataTimestamp:now-30001},s,undefined,now).reasons[0],"STALE_MARKET_DATA"));
test("excess per-trade loss rejected",()=>assert.equal(evaluateProposal({...p,quantity:.03},s,undefined,now).reasons[0],"PER_TRADE_LOSS_LIMIT"));
test("missing equity rejected",()=>assert.equal(evaluateProposal(p,{},undefined,now).reasons[0],"INVALID_SIMULATED_EQUITY"));
test("daily loss stop enforced",()=>assert.equal(evaluateProposal(p,{...s,dailyRealizedLossUsdt:.5},undefined,now).reasons[0],"DAILY_LOSS_STOP"));