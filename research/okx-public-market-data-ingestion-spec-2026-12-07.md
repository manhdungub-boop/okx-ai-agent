# OKX Public Market Data Ingestion Specification — 2026-12-07

## Purpose

Define a reproducible, public-data-only ingestion and validation path for the OKX Spot research engine. This is an implementation specification, not permission to trade.

## Safety boundary

- Use only public unauthenticated market-data endpoints.
- Do not request, store, transmit, or use API keys, secret keys, passphrases, cookies, or account credentials.
- No private account endpoints and no order endpoints.
- No Demo or Live order placement.
- No leverage, margin, transfers, or withdrawals.
- Keep all execution flags false. Do not change Production, DNS, D1, Workers, secrets, or deployment workflows.
- Research data may generate WATCH candidates only; it cannot enable execution or auto-promote a strategy.

## Official OKX REST endpoints

Base domain must match the user's OKX registration region. Confirm the appropriate regional domain before implementation; do not assume one region's hostname applies to all accounts.

| Purpose | Method and path | Key parameters | Required validation |
|---|---|---|---|
| Spot instruments | GET /api/v5/public/instruments | instType=SPOT; optionally instId | state is live; capture tickSz, lotSz, minSz, maxLmtSz, quoteCcy, baseCcy |
| Spot ticker | GET /api/v5/market/ticker | instId=BTC-USDT | ts, last, bidPx, askPx, bidSz, askSz, vol24h, volCcy24h |
| Spot tickers | GET /api/v5/market/tickers | instType=SPOT | Filter exact instrument IDs; validate returned timestamps |
| Order book | GET /api/v5/market/books | instId=BTC-USDT, sz | ts and seqId present; bids/asks sorted; prices and quantities positive |
| Candles | GET /api/v5/market/candles | instId, bar, limit | Parse [ts,o,h,l,c,vol,volCcy,volCcyQuote,confirm]; only confirm=1 is eligible |
| Historical candles | GET /api/v5/market/history-candles | instId, bar, after/before, limit | Pagination is chronological and duplicate-free |

Official documentation notes:
- Public market-data endpoints do not require authentication.
- The candles response includes a confirm field: 0 means incomplete; 1 means completed.
- The order-book response includes a server generation timestamp (ts) and sequence ID (seqId).
- Spot instrument metadata exposes exchange constraints such as tick size and lot size.
- Endpoint-specific rate limits apply. Respect the current official limits and use backoff; do not assume the maximum request rate is a recommended polling rate.

## Timeframe policy

Use UTC-based bars to avoid timezone boundary ambiguity:
- 1H: bar=1H
- 4H: bar=4H
- 1D: bar=1Dutc

Never treat a candle as complete based only on the wall clock. Require confirm=1. Also reject a candle whose timestamp is in the future or whose age exceeds the configured freshness threshold.

The latest returned candle may be incomplete. Do not repeatedly poll it aggressively; use the confirm flag and a bounded polling schedule.

## Data validation

### Candle checks

For every instrument/timeframe:
1. Exact instId matches the requested Spot market.
2. Parse all numeric fields as finite decimals; do not use binary floating point for price/quantity rounding.
3. Require confirm=1 for indicator calculations.
4. Require high >= max(open, close), low <= min(open, close), high >= low, and volume >= 0.
5. Sort by timestamp ascending; reject duplicates.
6. Check interval continuity; explicitly record gaps rather than silently forward-filling.
7. Record retrieval time, candle timestamp, source venue, instrument ID, bar size, and raw response hash.
8. Keep current incomplete candle separately for display only; never mix it into completed-candle indicators.

### Order-book checks

For each snapshot:
1. Require server ts and seqId.
2. Reject future or stale timestamps.
3. Require positive prices and nonnegative quantities.
4. Verify bids are descending and asks ascending.
5. Require best bid < best ask in continuous trading; if crossed/locked, classify as auction or data-quality exception and do not signal.
6. Store each snapshot immutably with source ts and seqId.
7. Do not infer direction from one snapshot. Track repeated observations and depth persistence.

## Liquidity metrics

For each side, compute cumulative quote notional within fixed bands around mid-price, for example 5, 10, 25, and 50 basis points:
- mid = (bestBid + bestAsk) / 2
- bidNotional(bps) = sum(price * qty) for bid levels whose price >= mid * (1 - bps/10000)
- askNotional(bps) = sum(price * qty) for ask levels whose price <= mid * (1 + bps/10000)
- imbalance(bps) = (bidNotional - askNotional) / (bidNotional + askNotional)

Record spread bps, depth on each side, imbalance per band, and changes over time. Compare at fixed sampling intervals. Flag large level additions/removals and avoid treating displayed liquidity as guaranteed executable liquidity.

## Cross-venue alignment

When comparing OKX and Binance:
- Align candle open timestamps exactly in UTC and use completed candles only.
- Compare mid-price or same-side executable quotes, not an OKX last trade against a Binance midpoint without labeling the mismatch.
- Record both venues' server timestamps and retrieval timestamps.
- Compute basis bps = (OKX mid - Binance mid) / ((OKX mid + Binance mid)/2) * 10000.
- Measure venue-specific spread, depth, fees, and estimated market impact separately.
- A basis difference alone is not arbitrage. Require realistic executable depth on both venues, fee schedules, transfer/settlement assumptions, latency, and operational risks.

## Research decision gates

- INSUFFICIENT_DATA: stale/missing timestamps, unconfirmed candles, gaps beyond tolerance, invalid book, or inconsistent venue data.
- WATCH: data passes but multi-timeframe structure or trigger is incomplete.
- PAPER_OBSERVATION_CANDIDATE_ONLY: all pre-defined setup, trigger, liquidity, cost, and risk checks pass. This is still not permission to place an order.
- NO_TRADE: expected reward/risk after fees and slippage is below the pre-set threshold, liquidity is poor, or regime is adverse.
- No live or demo execution state is defined by this research specification.

## Current research limitation

The available OKX connector in the current session exposes only a high-level chart/market snapshot and comparison/rank tools. It does not expose raw public candles, timestamped order-book depth, sequence IDs, or instrument metadata. Therefore:
- The latest OKX gateway snapshot can be used as a coarse 24-hour market observation only.
- The detailed OHLCV indicator table currently available in the project is Binance-derived, not OKX-derived.
- The previous OKX/Binance price differences are not an executable arbitrage measurement.
- Do not claim that this specification has been implemented or that direct OKX REST data has been collected until a supported, read-only public data transport is available and independently tested.

## References

- OKX API v5 official documentation: https://www.okx.com/docs-v5/en/
- Market-data overview: public endpoints do not require authentication; market data endpoints and cache behavior are documented there.
- Candlesticks endpoint: GET /api/v5/market/candles, including the confirm field.
- Order-book endpoint: GET /api/v5/market/books, including ts and seqId.
- Instruments endpoint: GET /api/v5/public/instruments, including Spot instrument metadata.

## Conclusion

The next engineering priority is a read-only OKX public-data adapter with deterministic timestamping, raw-response retention, schema validation, and no execution capability. Until that exists, maintain NO_TRADE / WATCH for BTC-USDT, ETH-USDT, and SOL-USDT. No position sizing or entry/stop/target should be proposed from the currently incomplete venue-specific evidence.
