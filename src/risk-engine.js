export const DEFAULT_POLICY = Object.freeze({
  capitalUsdt: 50,
  maxLossPerTradeUsdt: 0.25,
  dailyLossLimitUsdt: 0.50,
  weeklyLossLimitUsdt: 1.00,
  maxDrawdownUsdt: 2.50,
  maxConcurrentPositions: 2,
  maxPositionNotionalUsdt: 25,
  maxAggregateExposureUsdt: 50,
  allowedSymbols: ["BTC-USDT", "ETH-USDT"],
  allowedSides: ["buy"],
  allowedOrderTypes: ["limit"],
  minRewardRisk: 1.5,
  maxMarketDataAgeMs: 30_000
});

const finitePositive = n => Number.isFinite(n) && n > 0;
const reject = reason => ({ approved: false, reasons: [reason] });

export function evaluateProposal(p, state = {}, policy = DEFAULT_POLICY, now = Date.now()) {
  if (!p || typeof p !== "object") return reject("INVALID_PROPOSAL");
  if (!policy.allowedSymbols.includes(p.symbol)) return reject("SYMBOL_NOT_ALLOWED");
  if (!policy.allowedSides.includes(p.side)) return reject("SIDE_NOT_ALLOWED");
  if (!policy.allowedOrderTypes.includes(p.orderType)) return reject("ORDER_TYPE_NOT_ALLOWED");
  if (!finitePositive(p.quantity) || !finitePositive(p.limitPrice)) return reject("INVALID_ORDER_SIZE_OR_PRICE");
  if (!Number.isFinite(p.marketDataTimestamp) || p.marketDataTimestamp > now) return reject("INVALID_MARKET_DATA_TIMESTAMP");
  const age = now - p.marketDataTimestamp;
  if (age > policy.maxMarketDataAgeMs) return reject("STALE_MARKET_DATA");
  if (!finitePositive(p.stopLossPrice) || p.stopLossPrice >= p.limitPrice) return reject("INVALID_STOP_LOSS");
  if (!finitePositive(p.takeProfitPrice) || p.takeProfitPrice <= p.limitPrice) return reject("INVALID_TAKE_PROFIT");
  const notional = p.quantity * p.limitPrice;
  const modeledLoss = p.quantity * (p.limitPrice - p.stopLossPrice);
  const modeledReward = p.quantity * (p.takeProfitPrice - p.limitPrice);
  if (!finitePositive(notional) || notional > policy.maxPositionNotionalUsdt) return reject("POSITION_NOTIONAL_LIMIT");
  if (modeledLoss > policy.maxLossPerTradeUsdt) return reject("PER_TRADE_LOSS_LIMIT");
  if (modeledReward / modeledLoss < policy.minRewardRisk) return reject("REWARD_RISK_TOO_LOW");
  if (!Number.isFinite(state.equityUsdt) || state.equityUsdt <= 0 || state.equityUsdt > policy.capitalUsdt) return reject("INVALID_SIMULATED_EQUITY");
  if ((state.dailyRealizedLossUsdt ?? 0) >= policy.dailyLossLimitUsdt) return reject("DAILY_LOSS_STOP");
  if ((state.weeklyRealizedLossUsdt ?? 0) >= policy.weeklyLossLimitUsdt) return reject("WEEKLY_LOSS_STOP");
  if ((state.strategyDrawdownUsdt ?? 0) >= policy.maxDrawdownUsdt) return reject("DRAWDOWN_STOP");
  const positions = Array.isArray(state.openPositions) ? state.openPositions : [];
  if (positions.length >= policy.maxConcurrentPositions) return reject("CONCURRENT_POSITION_LIMIT");
  if (positions.some(x => x.symbol === p.symbol)) return reject("DUPLICATE_OPEN_SYMBOL");
  const exposure = positions.reduce((sum, x) => sum + (Number.isFinite(x.notionalUsdt) ? x.notionalUsdt : Infinity), 0);
  if (exposure + notional > policy.maxAggregateExposureUsdt) return reject("AGGREGATE_EXPOSURE_LIMIT");
  return { approved: true, reasons: [], metrics: { notionalUsdt: notional, modeledLossUsdt: modeledLoss, modeledRewardUsdt: modeledReward, rewardRisk: modeledReward / modeledLoss } };
}
