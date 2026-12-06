# Intraday Signal Quality Review — 2026-12-07

## Executive decision

**NO_TRADE / WATCH for BTC-USDT, ETH-USDT, and SOL-USDT.** Public-data research only. No account balance, private API, order endpoint, or execution permission was accessed.

## Data provenance and freshness

- OKX chart connector returned lastUpdate 2026-12-06 18:13:04 UTC approximately for BTC, ETH, SOL. These quotes are stale relative to a decision on 2026-12-07.
- Separate technical-analysis provider returned indicators without candle close timestamps, source venue confirmation, or raw OHLCV series.
- Technical tool currentPrice differs slightly across timeframes and concurrent queries. This suggests asynchronous snapshots or different calculation batches.
- Therefore, numbers below are diagnostic observations only, not live execution levels.

## Technical snapshots returned

| Pair | 1H | 4H | 1D |
|---|---|---|---|
| BTC | RSI 73; above SMA20/50 but below SMA200; MACD histogram +306.57; volume ratio 0.11 | RSI 34; below SMA20/50/200; MACD histogram +432.33; volume ratio 0.18 | RSI 19; below SMA20/50/200; MACD histogram -1,120.89; volume ratio 0.90 |
| ETH | RSI 69; above SMA20/50 but below SMA200; MACD histogram +7.20; volume ratio 0.17 | RSI 37; below SMA20/50/200; MACD histogram +8.11; volume ratio 0.25 | RSI 25; below SMA20/50/200; MACD histogram -9.06; volume ratio 0.99 |
| SOL | RSI 71; above SMA20/50 but below SMA200; MACD histogram +0.31; volume ratio 0.10 | RSI 39; above SMA20 but below SMA50/200; MACD histogram +0.61; volume ratio 0.30 | RSI 35; below SMA20/50/200; MACD histogram -0.36; volume ratio 1.27 |

BTC sentiment provider returned Fear & Greed approximately 69 (Greed), RSI 73, and reported volume trend -74%. This does not override the bearish daily trend and weak 1H/4H volume.

## Data quality defects

The technical provider returned implausible support/resistance arrays, including BTC support around 59,343 while price was around 46,346; ETH support around 1,637 while price was around 1,443; SOL support around 71.8 while price was around 61.75. Some reported resistance levels were below spot. These arrays are rejected.

The OKX chart connector volume24h label/units are ambiguous and lastUpdate is stale. They are not used for trade sizing or liquidity conclusions.

## Asset-by-asset decision

### BTC-USDT — NO_TRADE / WATCH
1H is short-term bullish but RSI 73 is extended and volume is only 0.11x provider average. 4H and 1D remain below SMA20/50/200, with negative daily MACD histogram. This is consistent with a short-term rebound inside a broader downtrend, not a confirmed trend reversal. Do not chase the 1H move or buy solely because daily RSI is oversold.

### ETH-USDT — NO_TRADE / WATCH
1H momentum is positive but volume is only 0.17x average and RSI is 69. 4H and 1D remain below key moving averages; daily MACD remains negative. No validated setup.

### SOL-USDT — NO_TRADE / WATCH
1H momentum is positive but RSI is 71 and volume is only 0.10x average. 4H is mixed and 1D remains bearish below SMA20/50/200. Do not chase the recent advance.

## Research interpretation

- 1H bullish signals can identify a tactical rebound.
- 4H/1D bearish structure says the larger trend has not reversed.
- Weak 1H/4H volume makes the rebound less convincing.
- Oversold daily RSI is a condition, not an entry trigger.

A higher-quality long setup would require synchronized completed candles from the same exchange; recomputed indicators from raw OHLCV; a 4H close and retest above a predeclared structural level with volume confirmation; a 1H trigger after retest; validated bid/ask spread and order-book depth; net reward/risk >= 2 after fees and conservative slippage; and positive out-of-sample expectancy within drawdown limits.

## Next research task

Prioritize raw OKX Spot candles and order-book snapshots with timestamps. Until the feed exposes auditable timestamps, confirmed candles, and internally consistent price levels, the system must return INSUFFICIENT_DATA rather than manufacture an entry/stop/target.

## Safety

Public-data research only. No private API calls, orders, transfers, withdrawals, leverage, Demo execution, or Live execution. Paper-trading buys remain disabled. No Production changes or deployment.