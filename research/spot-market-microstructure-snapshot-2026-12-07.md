# Spot Market Microstructure Snapshot — 2026-12-07

## Scope and decision

Binance Spot public order-book snapshot for BTCUSDT, ETHUSDT, SOLUSDT. This is cross-venue context only; the trading project is OKX, and this is not an OKX order book. Snapshot response did not expose a server timestamp, so results are transient observations, not durable liquidity evidence.

**Decision remains NO_TRADE / WATCH for all three pairs.** Do not infer a trade from one book snapshot.

## Best bid/ask and spread

| Pair | Best bid | Best ask | Quoted spread (bps) |
|---|---:|---:|---:|
| BTCUSDT | 46,425.54 | 46,425.55 | 0.0022 |
| ETHUSDT | 1,444.45 | 1,444.46 | 0.0692 |
| SOLUSDT | 61.92 | 61.93 | 1.6149 |

## Aggregated notional in first 20 levels

| Pair | Bid notional | Ask notional | Imbalance |
|---|---:|---:|---:|
| BTCUSDT | 117,718.74 USDT | 39,690.84 USDT | +49.57% |
| ETHUSDT | 114,104.06 USDT | 1,328,592.25 USDT | -84.18% |
| SOLUSDT | 1,655,847.24 USDT | 1,190,618.58 USDT | +16.34% |

Imbalance = (bid notional - ask notional) / (bid notional + ask notional).

Top-five levels showed different imbalances: BTC +63.35%, ETH -6.55%, SOL -14.67%. This difference shows why depth imbalance depends on the chosen depth window and should not be treated as a standalone directional signal.

## Interpretation and limitations

- BTC's visible book was bid-heavy at 20 levels, but the 1h/4h/1d trend filters remain mixed-to-bearish. A single snapshot can be cancelled, replenished, spoofed, or consumed; it does not confirm demand.
- ETH's 20-level ask notional was substantially larger than bid notional, but the top-five imbalance was near neutral. This is not enough to initiate a short or avoid a long on its own.
- SOL's book was modestly bid-heavy over 20 levels but ask-heavy over the first five levels. The signal is depth-window-sensitive.
- The displayed spreads are instantaneous quotes; they do not measure realized slippage for a target order size.
- No order-book timestamp, sequence ID, trade flow, depth history, or OKX venue snapshot was provided. Notional aggregation uses price × quantity at each visible level and does not account for hidden liquidity or market impact beyond displayed levels.

## Research conclusion

Order-book data is useful as a secondary execution-quality filter only after synchronized OHLCV establishes a valid setup. It cannot override the higher-timeframe trend conflict or the lack of a confirmed 4h reversal.

## Safety

Public Binance Spot data only. No private API, order placement, transfer, withdrawal, leverage, Demo execution, or Live execution. Paper buys remain disabled. No Production changes or deployment.