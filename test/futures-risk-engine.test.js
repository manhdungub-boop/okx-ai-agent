import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFuturesProposal, DEFAULT_FUTURES_POLICY } from "../src/futures-risk-engine.js";

const now = 1_800_000_000_000;
const state = {
  mode: "demo", source: "OKX_DEMO_RECONCILIATION", readOnly: true,
  equityUsdt: 50, openPositions: [],
  dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0, strategyDrawdownUsdt: 0,
  positionsHistoryRefresh: {"mode":"demo","readOnly":true,"status":"REFRESHED","complete":true,"historyGap":false,"streams":[{"instId":"BTC-USDT-SWAP","status":"REFRESHED","complete":true,"historyGap":false,"highWaterUTime":"1800000000000"},{"instId":"ETH-USDT-SWAP","status":"REFRESHED","complete":true,"historyGap":false,"highWaterUTime":"1800000000000"}]},
  pnlReconciliation: {"mode":"demo","readOnly":true,"status":"RECONCILED_COMPLETE","riskEngineEligible":true,"positionsHistoryComplete":true,"pnlImportComplete":true,"instruments":[{"instrumentId":"BTC-USDT-SWAP","matchedWithinTolerance":true,"exchangeComponentConsistency":true},{"instrumentId":"ETH-USDT-SWAP","matchedWithinTolerance":true,"exchangeComponentConsistency":true}]}
};
const long = {
  instrumentId: "BTC-USDT-SWAP", side: "long", orderType: "limit", marginMode: "isolated",
  leverage: 2, contracts: 0.0001, contractValue: 1, entryPrice: 60000, markPrice: 60000,
  stopLossPrice: 59000, takeProfitPrice: 63000, liquidationPrice: 57000,
  marketDataTimestamp: now
};
const short = { ...long, instrumentId: "ETH-USDT-SWAP", side: "short", entryPrice: 3000,
  markPrice: 3000, stopLossPrice: 3050, takeProfitPrice: 2850, liquidationPrice: 3300 };

test("approves bounded isolated long with liquidation buffer and reserves", () => {
  const result = evaluateFuturesProposal(long, state, DEFAULT_FUTURES_POLICY, now);
  assert.equal(result.approved, true);
  assert.ok(result.metrics.modeledLossUsdt <= 0.25);
  assert.equal(result.metrics.marginMode, "isolated");
});

test("approves bounded isolated short", () => {
  assert.equal(evaluateFuturesProposal(short, state, DEFAULT_FUTURES_POLICY, now).approved, true);
});

test("fails closed when risk-state provenance or strategy loss metrics are missing", () => {
  assert.equal(evaluateFuturesProposal(long, { ...state, source: undefined }, DEFAULT_FUTURES_POLICY, now).reasons[0], "UNTRUSTED_RISK_STATE");
  const { dailyRealizedLossUsdt, ...missing } = state;
  assert.equal(evaluateFuturesProposal(long, missing, DEFAULT_FUTURES_POLICY, now).reasons[0], "STRATEGY_RISK_METRICS_REQUIRED");
});

test("fails closed when either exchange-history completeness proof is absent or incomplete", () => {
  assert.equal(evaluateFuturesProposal(long, { ...state, positionsHistoryRefresh: undefined }, DEFAULT_FUTURES_POLICY, now).reasons[0], "POSITIONS_HISTORY_COMPLETENESS_REQUIRED");
  assert.equal(evaluateFuturesProposal(long, { ...state, pnlReconciliation: undefined }, DEFAULT_FUTURES_POLICY, now).reasons[0], "PNL_RECONCILIATION_COMPLETENESS_REQUIRED");
  assert.equal(evaluateFuturesProposal(long, { ...state, positionsHistoryRefresh: {
    ...state.positionsHistoryRefresh, historyGap: true
  } }, DEFAULT_FUTURES_POLICY, now).reasons[0], "POSITIONS_HISTORY_COMPLETENESS_REQUIRED");
  assert.equal(evaluateFuturesProposal(long, { ...state, pnlReconciliation: {
    ...state.pnlReconciliation, status: "MATCHED_NOT_PROOF_OF_COMPLETENESS"
  } }, DEFAULT_FUTURES_POLICY, now).reasons[0], "PNL_RECONCILIATION_COMPLETENESS_REQUIRED");
});

test("rejects daily, weekly and drawdown stops", () => {
  assert.equal(evaluateFuturesProposal(long, { ...state, dailyRealizedLossUsdt: 0.5 }, DEFAULT_FUTURES_POLICY, now).reasons[0], "DAILY_LOSS_STOP");
  assert.equal(evaluateFuturesProposal(long, { ...state, weeklyRealizedLossUsdt: 1 }, DEFAULT_FUTURES_POLICY, now).reasons[0], "WEEKLY_LOSS_STOP");
  assert.equal(evaluateFuturesProposal(long, { ...state, strategyDrawdownUsdt: 2.5 }, DEFAULT_FUTURES_POLICY, now).reasons[0], "DRAWDOWN_STOP");
});

test("rejects cross margin", () => {
  assert.equal(evaluateFuturesProposal({ ...long, marginMode: "cross" }, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "MARGIN_MODE_NOT_ALLOWED");
});

test("rejects leverage above policy", () => {
  assert.equal(evaluateFuturesProposal({ ...long, leverage: 3 }, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "LEVERAGE_LIMIT");
});

test("rejects liquidation before protective stop for long", () => {
  assert.equal(evaluateFuturesProposal({ ...long, liquidationPrice: 59500 }, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "INVALID_LONG_PRICE_ORDER");
});

test("rejects insufficient liquidation buffer", () => {
  assert.equal(evaluateFuturesProposal({ ...long, liquidationPrice: 58950 }, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "LIQUIDATION_BUFFER_TOO_SMALL");
});

test("rejects stale market data", () => {
  assert.equal(evaluateFuturesProposal({ ...long, marketDataTimestamp: now - 30001 }, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "STALE_MARKET_DATA");
});

test("rejects loss including fee and funding reserves over cap", () => {
  const p = { ...long, contracts: 0.01 };
  assert.equal(evaluateFuturesProposal(p, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "POSITION_NOTIONAL_LIMIT");
});

test("rejects duplicate instrument and position count overflow", () => {
  assert.equal(evaluateFuturesProposal(long, { ...state, openPositions: [{ instrumentId: long.instrumentId, notionalUsdt: 1, marginUsdt: 1 }] }, DEFAULT_FUTURES_POLICY, now).reasons[0], "DUPLICATE_OPEN_INSTRUMENT");
  assert.equal(evaluateFuturesProposal(long, { ...state, openPositions: [
    { instrumentId: "X", notionalUsdt: 1, marginUsdt: 1 },
    { instrumentId: "Y", notionalUsdt: 1, marginUsdt: 1 }
  ] }, DEFAULT_FUTURES_POLICY, now).reasons[0], "CONCURRENT_POSITION_LIMIT");
});

test("rejects invalid numeric overflow and insufficient margin", () => {
  assert.equal(evaluateFuturesProposal({ ...long, contracts: Number.MAX_VALUE }, state, DEFAULT_FUTURES_POLICY, now).reasons[0], "INVALID_RISK_METRICS");
  assert.equal(evaluateFuturesProposal(long, { ...state, equityUsdt: 1 }, DEFAULT_FUTURES_POLICY, now).reasons[0], "INSUFFICIENT_SIMULATED_MARGIN");
});
