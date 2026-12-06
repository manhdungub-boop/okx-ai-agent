# Synchronized Spot Market Review — 2026-12-07

## Scope and safety

- Research only; public market data only.
- No authenticated/private API, no order submission, no paper order execution.
- No leverage, margin, transfer, withdrawal, or production deployment.
- This document is a point-in-time observation, not a forecast or personalized investment recommendation.

## Retrieval time

- OKX gateway market snapshot: 2026-12-06 18:19:10 UTC (2026-12-07 01:19:10 ICT).
- Binance Spot book-ticker snapshot: retrieved in the same research session, shortly after the OKX snapshot.
- Binance OHLCV: 299 completed candles per symbol/timeframe were available after excluding the still-forming candle. No timestamp gaps were found in those 299 completed rows.
- Binance is the source for the raw OHLCV calculations below. OKX gateway is the source for the 24-hour price snapshot. These are separate feeds and are not a synchronized tradeable cross-venue quote.

## OKX 24-hour snapshot

| Instrument | Last price (USDT) | 24h change | 24h high | 24h low |
|---|---:|---:|---:|---:|
| BTC-USDT | 46,246.50 | +5.16% | 47,312.40 | 42,543.00 |
| ETH-USDT | 1,440.84 | +7.66% | 1,464.99 | 1,300.01 |
| SOL-USDT | 61.76 | +8.89% | 63.00 | 55.44 |

All three assets showed a strong 24-hour rebound at retrieval. This is not sufficient to establish a trend reversal; the rebound must be evaluated against completed higher-timeframe structure and subsequent closes.

## Binance Spot completed-candle calculations

Indicators were recomputed from raw Binance Spot OHLCV:
- RSI(14), Wilder smoothing
- SMA(20), SMA(50), SMA(200)
- Volume ratio = latest completed candle volume / mean volume of the preceding 20 completed candles
- The currently forming candle was excluded.
- No missing timestamp intervals were found among the 299 completed candles for each row.

| Asset | TF | Latest completed close | Latest candle open UTC | RSI(14) | SMA20 | SMA50 | SMA200 | Volume ratio |
|---|---|---:|---|---:|---:|---:|---:|---:|
| BTC | 1H | 46,458.28 | 2026-12-06 17:00 | 62.42 | 44,641.05 | 44,829.64 | 54,774.61 | 0.66x |
| BTC | 4H | 46,416.87 | 2026-12-06 12:00 | 39.81 | 47,558.97 | 54,818.92 | 64,410.27 | 0.68x |
| BTC | 1D | 43,078.71 | 2026-12-05 00:00 | 11.35 | 58,822.34 | 69,926.84 | 70,918.99 | 3.83x |
| ETH | 1H | 1,440.70 | 2026-12-06 17:00 | 60.53 | 1,395.21 | 1,396.96 | 1,581.33 | 0.52x |
| ETH | 4H | 1,436.38 | 2026-12-06 12:00 | 44.10 | 1,464.36 | 1,582.91 | 1,838.78 | 0.74x |
| ETH | 1D | 1,329.78 | 2026-12-05 00:00 | 15.53 | 1,664.37 | 2,011.14 | 2,083.12 | 4.32x |
| SOL | 1H | 61.83 | 2026-12-06 17:00 | 63.55 | 59.51 | 58.37 | 67.59 | 0.76x |
| SOL | 4H | 61.73 | 2026-12-06 12:00 | 46.99 | 61.56 | 67.63 | 75.77 | 0.91x |
| SOL | 1D | 56.63 | 2026-12-05 00:00 | 20.04 | 69.94 | 84.29 | 86.99 | 2.99x |

Important timing qualification: the latest completed daily candle in this table is the candle opened on Dec 5 UTC. The Dec 6 UTC daily candle was still forming at retrieval. Therefore the very low daily RSI values describe the preceding completed daily candle, not the current unfinished rebound.

## Binance best bid/ask snapshot

| Asset | Best bid | Best ask | Quoted spread |
|---|---:|---:|---:|
| BTCUSDT | 46,253.54 | 46,253.55 | 0.002 bps |
| ETHUSDT | 1,440.79 | 1,440.80 | 0.069 bps |
| SOLUSDT | 61.75 | 61.76 | 1.619 bps |

This is top-of-book only. It does not measure depth, market impact, queue position, hidden liquidity, or execution quality. A single BBO snapshot is not a directional signal.

## Cross-venue indicative basis

Comparing the OKX gateway last price with the Binance BBO midpoint:
- BTC: Binance midpoint is approximately 0.0152% above the OKX last price.
- ETH: Binance midpoint is approximately 0.0031% below the OKX last price.
- SOL: Binance midpoint is approximately 0.0081% below the OKX last price.

These differences are tiny and may be caused by asynchronous timestamps and feed methodology. They are not an arbitrage opportunity calculation: fees, transfer costs, latency, depth, slippage, and executable prices on both venues have not been measured.

## Assessment

- BTC: 1H rebound is positive, but completed 4H close remains below SMA20 and SMA50; daily structure remains materially weak. No confirmed reversal.
- ETH: 1H rebound is positive, but completed 4H close remains below SMA20 and SMA50; daily structure remains materially weak. No confirmed reversal.
- SOL: 1H and 4H are comparatively stronger; 4H close is slightly above SMA20 but remains below SMA50 and SMA200. This is the strongest watch candidate, not a buy signal.
- The 24-hour gains are already substantial. Chasing the move before a confirmed 4H close/retest and volume confirmation creates poor entry discipline.

## Decision

**BTC-USDT: NO_TRADE / WATCH**  
Wait for a completed 4H close above SMA20 and a successful retest; require a completed 1H trigger and volume confirmation.

**ETH-USDT: NO_TRADE / WATCH**  
Wait for 4H structure to recover above SMA20 and demonstrate a higher low. Do not infer a buy from the daily oversold reading or 24-hour rebound.

**SOL-USDT: NO_TRADE / WATCH — strongest observation candidate**  
Monitor whether 4H can sustain above SMA20 and progress toward SMA50 with a confirmed higher low and stronger volume. No entry while confirmation and venue-specific liquidity checks are missing.

No entry, stop, target, size, or expected reward/risk is proposed because the required OKX completed-candle series, timestamped full-depth book history, actual account balance/holdings, and fee tier were not independently available in this snapshot.

## Next research gates

1. Obtain direct OKX public REST candles for BTC-USDT, ETH-USDT, and SOL-USDT on 1H/4H/1D, including each candle's confirm flag and server timestamp.
2. Obtain timestamped OKX order-book snapshots with sequence IDs at fixed intervals; compute cumulative depth in fixed USDT bands and compare across time, not just level count.
3. Align OKX and Binance observations to the same UTC timestamps; measure basis, spread, depth, and realistic taker/maker costs.
4. Re-run the existing walk-forward strategy evaluation with the new venue-specific data and untouched holdout periods.
5. Keep all execution flags false until data, strategy, risk, and security gates pass independently.

## Source and method notes

- OKX API documentation describes public market-data endpoints for tickers, order books, candles, and instrument metadata; public market data does not require API authentication.
- This session used the OKX gateway market snapshot for last price/24h change and Binance Spot public endpoints for raw OHLCV and BBO. Direct raw OKX candles and full-depth order-book history were not retrieved here.
- Calculations are reproducible from the source candle series; indicators are descriptive and do not establish predictive edge.
