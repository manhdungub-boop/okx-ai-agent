# Independent OHLCV Recalculation — 2026-12-07

## Decision

**NO_TRADE / WATCH** for BTCUSDT, ETHUSDT, and SOLUSDT. This is research only. Raw chart feed was Binance, not OKX. Do not treat these figures as OKX execution prices or order levels.

## Method and as-of

- Local decision timestamp: 2026-12-07 01:16 ICT (2026-12-06 18:16 UTC).
- Retrieved 300 OHLCV bars per symbol and timeframe from the chart connector for 1h, 4h, and 1d.
- Excluded the currently forming candle using open_time + timeframe_seconds <= as_of timestamp.
- Calculated RSI(14) with Wilder smoothing, MACD(12,26,9), ATR(14) with Wilder smoothing, SMA20/50/200, and last completed candle volume relative to the preceding 20 completed candles' average.
- 299 completed candles remained per symbol/timeframe; no timestamp gaps; OHLC bounds and nonnegative volume checks passed.
- Latest completed 1h candle opened 2026-12-06 17:00 UTC; 4h candle opened 12:00 UTC; 1d candle opened 2026-12-05 00:00 UTC.
- These are independently recalculated values from the returned feed, not exchange-verified official indicators. The connector identifies Binance as the chart data source.

## Results

| Pair | TF | Last close | RSI14 | MACD hist | ATR14 | SMA20 | SMA50 | SMA200 | Last vol / prior 20 avg |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BTCUSDT | 1h | 46,458.28 | 62.42 | +359.29 | 962.79 | 44,641.05 | 44,829.64 | 54,774.61 | 0.66x |
| BTCUSDT | 4h | 46,416.87 | 39.81 | +248.41 | 2,232.94 | 47,558.97 | 54,818.92 | 64,410.27 | 0.68x |
| BTCUSDT | 1d | 43,078.71 | 11.35 | -1,117.70 | 3,887.63 | 58,822.34 | 69,926.84 | 70,918.99 | 3.83x |
| ETHUSDT | 1h | 1,440.70 | 60.53 | +8.23 | 28.84 | 1,395.21 | 1,396.96 | 1,581.33 | 0.52x |
| ETHUSDT | 4h | 1,436.38 | 44.10 | +3.29 | 62.99 | 1,464.36 | 1,582.91 | 1,838.78 | 0.74x |
| ETHUSDT | 1d | 1,329.78 | 15.53 | -10.35 | 122.12 | 1,664.37 | 2,011.14 | 2,083.12 | 4.32x |
| SOLUSDT | 1h | 61.83 | 63.55 | +0.373 | 1.228 | 59.51 | 58.37 | 67.59 | 0.76x |
| SOLUSDT | 4h | 61.73 | 46.99 | +0.412 | 2.691 | 61.56 | 67.63 | 75.77 | 0.91x |
| SOLUSDT | 1d | 56.63 | 20.04 | -0.425 | 5.407 | 69.94 | 84.29 | 86.99 | 2.99x |

## Interpretation

- All three daily trends remain below SMA20/50/200, with negative daily MACD histogram and very low RSI. The 5 Dec completed daily candles had unusually high volume (about 3.0x–4.3x the preceding 20-day average), consistent with heavy selling/volatility rather than a confirmed reversal.
- All three 1h MACD histograms are positive and prices are above SMA20/50, showing a rebound on the short timeframe. However, last completed 1h volume is below its preceding 20-bar average.
- All three 4h closes remain below SMA20; BTC and ETH also remain below SMA50/200. SOL is marginally above SMA20 but below SMA50/200. No broad multi-timeframe trend reversal is confirmed.
- Daily RSI oversold is not a buy trigger. A strong bounce after a high-volume selloff can still fail.

## Trade decision

### BTCUSDT — NO_TRADE / WATCH
Short-term rebound; 4h and daily structure bearish. Require 4h close and successful retest above SMA20/structural resistance, stronger volume, and a fresh 1h trigger before even considering a paper candidate.

### ETHUSDT — NO_TRADE / WATCH
Short-term rebound; 4h close remains below SMA20 and daily trend remains weak. No validated setup.

### SOLUSDT — NO_TRADE / WATCH
4h is closest to a short-term recovery, but price remains below SMA50/200 and daily trend remains weak. Do not buy a marginal SMA20 reclaim without confirmation.

## Execution blockers

- No OKX raw candles with synchronized timestamps were obtained in this pass; this data source is Binance.
- No validated order-book depth, bid/ask spread, or market impact snapshot was obtained.
- No account-specific holdings, available balance, risk capacity, or existing exposure was available.
- Therefore no entry, stop, target, position size, or expected net R multiple is issued.

## Safety

Public OHLCV research only. No private API, order placement, transfer, withdrawal, leverage, Demo execution, or Live execution. Paper buys remain disabled. No Production changes or deployment.