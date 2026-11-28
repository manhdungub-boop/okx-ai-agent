export const DEFAULT_POLICY = Object.freeze({
  capitalUsdt: 50,
  maxLossPerTradeUsdt: 0.25,
  dailyLossLimitUsdt: 0.5,
  weeklyLossLimitUsdt: 1,
  maxDrawdownUsdt: 2.5,
  maxConcurrentPositions: 2,
  maxPositionNotionalUsdt: 25,
  maxAggregateExposureUsdt: 50,
  allowedSymbols: ["BTC-USDT", "ETH-USDT"],
  allowedSides: ["buy"],
  allowedOrderTypes: ["limit"],
  minRewardRisk: 1.5,
  maxMarketDataAgeMs: 30000
});

const positive = n => Number.isFinite(n) && n > 0;
const nonNegative = n => Number.isFinite(n) && n >= 0;
const deny = reason => ({ approved: false, reasons: [reason] });
const validPolicy = p =>
  p && typeof p === "object" &&
  positive(p.capitalUsdt) && nonNegative(p.maxLossPerTradeUsdt) &&
  positive(p.dailyLossLimitUsdt) && positive(p.weeklyLossLimitUsdt) &&
  positive(p.maxDrawdownUsdt) && Number.isInteger(p.maxConcurrentPositions) && p.maxConcurrentPositions > 0 &&
  positive(p.maxPositionNotionalUsdt) && positive(p.maxAggregateExposureUsdt) &&
  positive(p.minRewardRisk) && nonNegative(p.maxMarketDataAgeMs) &&
  Array.isArray(p.allowedSymbols) && p.allowedSymbols.length > 0 &&
  Array.isArray(p.allowedSides) && p.allowedSides.length > 0 &&
  Array.isArray(p.allowedOrderTypes) && p.allowedOrderTypes.length > 0;

export function evaluateProposal(p, s = {}, policy = DEFAULT_POLICY, now = Date.now()) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return deny("INVALID_PROPOSAL");
  if (!validPolicy(policy)) return deny("INVALID_POLICY");
  if (!policy.allowedSymbols.includes(p.symbol)) return deny("SYMBOL_NOT_ALLOWED");
  if (!policy.allowedSides.includes(p.side)) return deny("SIDE_NOT_ALLOWED");
  if (!policy.allowedOrderTypes.includes(p.orderType)) return deny("ORDER_TYPE_NOT_ALLOWED");
  if (!positive(p.quantity) || !positive(p.limitPrice)) return deny("INVALID_ORDER_SIZE_OR_PRICE");
  if (!Number.isFinite(p.marketDataTimestamp) || !Number.isFinite(now) || p.marketDataTimestamp > now) return deny("INVALID_MARKET_DATA_TIMESTAMP");
  if (now - p.marketDataTimestamp > policy.maxMarketDataAgeMs) return deny("STALE_MARKET_DATA");
  if (!positive(p.stopLossPrice) || p.stopLossPrice >= p.limitPrice) return deny("INVALID_STOP_LOSS");
  if (!positive(p.takeProfitPrice) || p.takeProfitPrice <= p.limitPrice) return deny("INVALID_TAKE_PROFIT");

  const notional = p.quantity * p.limitPrice;
  const loss = p.quantity * (p.limitPrice - p.stopLossPrice);
  const reward = p.quantity * (p.takeProfitPrice - p.limitPrice);
  if (!positive(notional) || !positive(loss) || !positive(reward) || !Number.isFinite(notional) || !Number.isFinite(loss) || !Number.isFinite(reward)) return deny("INVALID_RISK_METRICS");
  if (notional > policy.maxPositionNotionalUsdt) return deny("POSITION_NOTIONAL_LIMIT");
  if (loss > policy.maxLossPerTradeUsdt) return deny("PER_TRADE_LOSS_LIMIT");
  const rewardRisk = reward / loss;
  if (!Number.isFinite(rewardRisk) || rewardRisk < policy.minRewardRisk) return deny("REWARD_RISK_TOO_LOW");

  if (!s || typeof s !== "object" || !positive(s.equityUsdt) || s.equityUsdt > policy.capitalUsdt) return deny("INVALID_SIMULATED_EQUITY");
  const dailyLoss = s.dailyRealizedLossUsdt ?? 0;
  const weeklyLoss = s.weeklyRealizedLossUsdt ?? 0;
  const drawdown = s.strategyDrawdownUsdt ?? 0;
  if (!nonNegative(dailyLoss) || !nonNegative(weeklyLoss) || !nonNegative(drawdown)) return deny("INVALID_RISK_STATE");
  if (dailyLoss >= policy.dailyLossLimitUsdt) return deny("DAILY_LOSS_STOP");
  if (weeklyLoss >= policy.weeklyLossLimitUsdt) return deny("WEEKLY_LOSS_STOP");
  if (drawdown >= policy.maxDrawdownUsdt) return deny("DRAWDOWN_STOP");

  const positions = s.openPositions ?? [];
  if (!Array.isArray(positions)) return deny("INVALID_POSITION_STATE");
  if (positions.length >= policy.maxConcurrentPositions) return deny("CONCURRENT_POSITION_LIMIT");
  let exposure = 0;
  for (const position of positions) {
    if (!position || typeof position.symbol !== "string" || !positive(position.notionalUsdt)) return deny("INVALID_POSITION_STATE");
    if (position.symbol === p.symbol) return deny("DUPLICATE_OPEN_SYMBOL");
    exposure += position.notionalUsdt;
    if (!Number.isFinite(exposure)) return deny("INVALID_POSITION_STATE");
  }
  if (exposure + notional > policy.maxAggregateExposureUsdt) return deny("AGGREGATE_EXPOSURE_LIMIT");

  return {
    approved: true,
    reasons: [],
    metrics: { notionalUsdt: notional, modeledLossUsdt: loss, modeledRewardUsdt: reward, rewardRisk }
  };
}
