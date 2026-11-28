export const DEFAULT_POLICY = Object.freeze({capitalUsdt:50,maxLossPerTradeUsdt:0.25,dailyLossLimitUsdt:0.5,weeklyLossLimitUsdt:1,maxDrawdownUsdt:2.5,maxConcurrentPositions:2,maxPositionNotionalUsdt:25,maxAggregateExposureUsdt:50,allowedSymbols:["BTC-USDT","ETH-USDT"],allowedSides:["buy"],allowedOrderTypes:["limit"],minRewardRisk:1.5,maxMarketDataAgeMs:30000});
const positive=n=>Number.isFinite(n)&&n>0;
const deny=reason=>({approved:false,reasons:[reason]});
export function evaluateProposal(p,s={},policy=DEFAULT_POLICY,now=Date.now()){
 if(!p||typeof p!=="object")return deny("INVALID_PROPOSAL");
 if(!policy.allowedSymbols.includes(p.symbol))return deny("SYMBOL_NOT_ALLOWED");
 if(!policy.allowedSides.includes(p.side))return deny("SIDE_NOT_ALLOWED");
 if(!policy.allowedOrderTypes.includes(p.orderType))return deny("ORDER_TYPE_NOT_ALLOWED");
 if(!positive(p.quantity)||!positive(p.limitPrice))return deny("INVALID_ORDER_SIZE_OR_PRICE");
 if(!Number.isFinite(p.marketDataTimestamp)||p.marketDataTimestamp>now)return deny("INVALID_MARKET_DATA_TIMESTAMP");
 if(now-p.marketDataTimestamp>policy.maxMarketDataAgeMs)return deny("STALE_MARKET_DATA");
 if(!positive(p.stopLossPrice)||p.stopLossPrice>=p.limitPrice)return deny("INVALID_STOP_LOSS");
 if(!positive(p.takeProfitPrice)||p.takeProfitPrice<=p.limitPrice)return deny("INVALID_TAKE_PROFIT");
 const notional=p.quantity*p.limitPrice,loss=p.quantity*(p.limitPrice-p.stopLossPrice),reward=p.quantity*(p.takeProfitPrice-p.limitPrice);
 if(!positive(notional)||notional>policy.maxPositionNotionalUsdt)return deny("POSITION_NOTIONAL_LIMIT");
 if(loss>policy.maxLossPerTradeUsdt)return deny("PER_TRADE_LOSS_LIMIT");
 if(reward/loss<policy.minRewardRisk)return deny("REWARD_RISK_TOO_LOW");
 if(!positive(s.equityUsdt)||s.equityUsdt>policy.capitalUsdt)return deny("INVALID_SIMULATED_EQUITY");
 if((s.dailyRealizedLossUsdt??0)>=policy.dailyLossLimitUsdt)return deny("DAILY_LOSS_STOP");
 if((s.weeklyRealizedLossUsdt??0)>=policy.weeklyLossLimitUsdt)return deny("WEEKLY_LOSS_STOP");
 if((s.strategyDrawdownUsdt??0)>=policy.maxDrawdownUsdt)return deny("DRAWDOWN_STOP");
 const positions=Array.isArray(s.openPositions)?s.openPositions:[];
 if(positions.length>=policy.maxConcurrentPositions)return deny("CONCURRENT_POSITION_LIMIT");
 if(positions.some(x=>x.symbol===p.symbol))return deny("DUPLICATE_OPEN_SYMBOL");
 const exposure=positions.reduce((a,x)=>a+(Number.isFinite(x.notionalUsdt)?x.notionalUsdt:Infinity),0);
 if(exposure+notional>policy.maxAggregateExposureUsdt)return deny("AGGREGATE_EXPOSURE_LIMIT");
 return {approved:true,reasons:[],metrics:{notionalUsdt:notional,modeledLossUsdt:loss,modeledRewardUsdt:reward,rewardRisk:reward/loss}};
}