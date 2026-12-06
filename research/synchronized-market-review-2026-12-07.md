# Research Note — Synchronized Snapshot Review — 2026-12-07

## Decision

**NO_TRADE / WATCH.** This is a public-data research assessment, not an order instruction. No order endpoint, private API, or account balance was accessed.

## Source and freshness

The OKX chart connector returned a lastUpdate timestamp of **2026-12-06 18:09:34–18:09:35 UTC** for BTC, ETH, and SOL. These are not current quotes for a decision made later on 2026-12-07. The technical-analysis connector did not expose candle close timestamps, so it cannot establish whether all calculations use the same completed candles.

## Snapshot returned by OKX chart connector

| Pair | Price (USDT) | 24h change | 24h low | 24h high |
|---|---:|---:|---:|---:|
| BTC-USDT | 46,507.20 | +4.83% | 42,543.00 | 47,312.40 |
| ETH-USDT | 1,444.71 | +6.90% | 1,300.01 | 1,464.99 |
| SOL-USDT | 61.91 | +8.79% | 55.44 | 63.00 |

The connector's volume24h units are ambiguous/inconsistent with the prose label, so volume values are not used in this decision.

## Technical indicator snapshot returned by a separate provider

- BTC 4h: RSI 35; price below SMA20 47,258.87, SMA50 54,564.34, SMA200 64,257.27; MACD histogram +442.71; volume ratio 0.17; provider overall signal neutral.
- BTC 1d: RSI 20; price below SMA20 57,903.65, SMA50 69,227.19, SMA200 70,763.77; MACD histogram -1,109.95; provider overall signal neutral.
- ETH 4h: RSI 37; price below SMA20 1,460.50, SMA50 1,578.83, SMA200 1,834.67; MACD histogram +8.22; volume ratio 0.24; provider overall signal neutral.
- SOL 4h: RSI 40; price above SMA20 61.44 but below SMA50 67.45 and SMA200 75.62; MACD histogram +0.62; volume ratio 0.30; provider overall signal neutral.

## Quality assessment

**High risk of false precision.** These tools do not expose raw OHLCV arrays, candle timestamps, indicator lookback details, or a reproducible calculation path. Their technical levels are internally implausible: for example, reported BTC supports are around 59,500–60,386 while spot is around 46,509; ETH support levels around 1,668–1,697 are above spot around 1,445; SOL support levels around 70–72 are above spot around 62. These cannot safely be treated as support levels.

The daily and 4h BTC momentum readings also point in different directions: 4h MACD histogram positive while daily histogram is negative. This may reflect a short-term rebound inside a broader downtrend, not a confirmed reversal.

## Asset decisions

### BTC-USDT — WATCH / NO_TRADE
The daily and 4h moving-average structures are bearish. The daily RSI is reported oversold, but oversold is not an entry trigger. A positive 4h MACD histogram is not enough to override the daily bearish structure, especially with weak reported 4h volume and missing candle timestamps.

### ETH-USDT — WATCH / NO_TRADE
The reported 4h price remains below SMA20/50/200. A positive MACD histogram can represent a countertrend bounce. Weak reported volume and implausible support levels invalidate precise entry/stop calculations.

### SOL-USDT — WATCH / NO_TRADE
Price is slightly above SMA20 but below SMA50 and SMA200. The provider's bullish trend label is based on the price being above SMA20, while the longer averages remain overhead. Low reported volume and invalid support levels prevent a reliable entry decision.

## Decision rules retained

1. Do not buy solely because RSI is oversold.
2. Do not chase the strongest 24h gainer; relative strength is not an entry signal.
3. Require synchronized, completed 1D/4H/1H candles from the same venue before defining levels.
4. Recompute indicators from raw candles and document formulas/lookbacks.
5. Verify best bid/ask, spread, depth, fee tier, and slippage before estimating net reward/risk.
6. Define invalidation, stop, target, and time stop before entry; do not move a stop farther away.
7. Paper test only, with chronological out-of-sample windows and stressed transaction costs.

## What is needed to upgrade from WATCH

- Raw OKX Spot candles for BTC-USDT, ETH-USDT, SOL-USDT at 1D, 4H, and 1H, including timestamp, confirm, OHLC, and volume fields.
- Public order-book snapshot and ticker timestamp for spread/depth checks.
- Explicit fee assumption and conservative slippage model.
- Consistent recomputation and automated data-quality checks.
- A candidate strategy that passes predeclared out-of-sample and drawdown gates.

## Safety

Public market data only. No authenticated endpoints, orders, transfers, withdrawals, leverage, demo execution, or live execution. Production remains unchanged. The current research does not authorize trade execution.
