import test from "node:test";
import assert from "node:assert/strict";
import { evaluateProposal } from "../src/risk-engine.js";

const now = 1_800_000_000_000;
const proposal = { symbol:"BTC-USDT", side:"buy", orderType:"limit", quantity:0.01, limitPrice:100, stopLossPrice:90, takeProfitPrice:120, marketDataTimestamp:now };
const state = { equityUsdt:50, dailyRealizedLossUsdt:0, weeklyRealizedLossUsdt:0, strategyDrawdownUsdt:0, openPositions:[] };

test("accepts a valid demo proposal within policy", () => assert.equal(evaluateProposal(proposal,state,undefined,now).approved,true));
test("rejects unsupported instruments", () => assert.equal(evaluateProposal({...proposal,symbol:"DOGE-USDT"},state,undefined,now).reasons[0],"SYMBOL_NOT_ALLOWED"));
test("rejects stale market data", () => assert.equal(evaluateProposal({...proposal,marketDataTimestamp:now-30_001},state,undefined,now).reasons[0],"STALE_MARKET_DATA"));
test("rejects risk above per-trade cap", () => assert.equal(evaluateProposal({...proposal,quantity:0.03},state,undefined,now).reasons[0],"PER_TRADE_LOSS_LIMIT"));
test("rejects missing equity", () => assert.equal(evaluateProposal(proposal,{},undefined,now).reasons[0],"INVALID_SIMULATED_EQUITY"));
test("rejects daily loss stop", () => assert.equal(evaluateProposal(proposal,{...state,dailyRealizedLossUsdt:0.5},undefined,now).reasons[0],"DAILY_LOSS_STOP"));
