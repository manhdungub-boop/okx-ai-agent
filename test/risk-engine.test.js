import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_POLICY, evaluateProposal } from "../src/risk-engine.js";

const now = 1800000000000;
const proposal = {
  symbol: "BTC-USDT", side: "buy", orderType: "limit", quantity: 0.01,
  limitPrice: 100, stopLossPrice: 90, takeProfitPrice: 120,
  marketDataTimestamp: now
};
const state = {
  equityUsdt: 50, dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0,
  strategyDrawdownUsdt: 0, openPositions: []
};
const evaluate = (p = proposal, s = state) => evaluateProposal(p, s, undefined, now);

test("valid proposal passes", () => assert.equal(evaluate().approved, true));
test("unsupported symbol rejected", () => assert.equal(evaluate({ ...proposal, symbol: "DOGE-USDT" }).reasons[0], "SYMBOL_NOT_ALLOWED"));
test("unsupported side rejected", () => assert.equal(evaluate({ ...proposal, side: "sell" }).reasons[0], "SIDE_NOT_ALLOWED"));
test("unsupported order type rejected", () => assert.equal(evaluate({ ...proposal, orderType: "market" }).reasons[0], "ORDER_TYPE_NOT_ALLOWED"));
test("stale data rejected", () => assert.equal(evaluate({ ...proposal, marketDataTimestamp: now - 30001 }).reasons[0], "STALE_MARKET_DATA"));
test("future market data rejected", () => assert.equal(evaluate({ ...proposal, marketDataTimestamp: now + 1 }).reasons[0], "INVALID_MARKET_DATA_TIMESTAMP"));
test("excess per-trade loss rejected", () => assert.equal(evaluate({ ...proposal, quantity: 0.03 }).reasons[0], "PER_TRADE_LOSS_LIMIT"));
test("missing equity rejected", () => assert.equal(evaluate(proposal, {}).reasons[0], "INVALID_SIMULATED_EQUITY"));
test("daily loss stop enforced", () => assert.equal(evaluate(proposal, { ...state, dailyRealizedLossUsdt: 0.5 }).reasons[0], "DAILY_LOSS_STOP"));
test("negative or non-finite loss state rejected", () => {
  assert.equal(evaluate(proposal, { ...state, dailyRealizedLossUsdt: -1 }).reasons[0], "INVALID_RISK_STATE");
  assert.equal(evaluate(proposal, { ...state, weeklyRealizedLossUsdt: NaN }).reasons[0], "INVALID_RISK_STATE");
});
test("weekly loss stop enforced", () => assert.equal(evaluate(proposal, { ...state, weeklyRealizedLossUsdt: 1 }).reasons[0], "WEEKLY_LOSS_STOP"));
test("drawdown stop enforced", () => assert.equal(evaluate(proposal, { ...state, strategyDrawdownUsdt: 2.5 }).reasons[0], "DRAWDOWN_STOP"));
test("duplicate symbol rejected", () => assert.equal(evaluate(proposal, { ...state, openPositions: [{ symbol: "BTC-USDT", notionalUsdt: 10 }] }).reasons[0], "DUPLICATE_OPEN_SYMBOL"));
test("invalid or negative position exposure rejected", () => {
  assert.equal(evaluate(proposal, { ...state, openPositions: [{ symbol: "ETH-USDT", notionalUsdt: -10 }] }).reasons[0], "INVALID_POSITION_STATE");
  assert.equal(evaluate(proposal, { ...state, openPositions: [{ symbol: "ETH-USDT", notionalUsdt: NaN }] }).reasons[0], "INVALID_POSITION_STATE");
});
test("aggregate exposure limit enforced", () => assert.equal(evaluate(proposal, { ...state, openPositions: [{ symbol: "ETH-USDT", notionalUsdt: 50 }] }).reasons[0], "AGGREGATE_EXPOSURE_LIMIT"));
test("overflowed derived risk metrics rejected", () => assert.equal(evaluate({ ...proposal, quantity: 1e308, limitPrice: 1e308, stopLossPrice: 1, takeProfitPrice: 1.5e308 }).reasons[0], "INVALID_RISK_METRICS"));
test("invalid stop loss rejected", () => assert.equal(evaluate({ ...proposal, stopLossPrice: 100 }).reasons[0], "INVALID_STOP_LOSS"));
test("reward/risk below policy rejected", () => assert.equal(evaluate({ ...proposal, takeProfitPrice: 105 }).reasons[0], "REWARD_RISK_TOO_LOW"));

test("invalid policy rejected before proposal evaluation", () => {
  const invalidPolicy = { ...DEFAULT_POLICY };
  invalidPolicy.capitalUsdt = NaN;
  assert.equal(evaluateProposal(proposal, state, invalidPolicy, now).reasons[0], "INVALID_POLICY");
});
