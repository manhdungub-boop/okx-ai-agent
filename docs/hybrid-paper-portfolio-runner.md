# Hybrid historical portfolio runner

This runner connects completed-candle decisions from the hybrid regime router to the deterministic paper portfolio engine.

## Input
A JSON document with:
- `candles`: instrument ID to chronological OKX-style candle arrays `[timestamp, open, high, low, close, volume]`.
- `funding_events`: perpetual instrument ID to historical settlement objects `{timestamp, rate}`.
- Optional `initial_equity_usdt`, `fee_rate`, and `slippage`.

All instrument histories must have identical completed-candle timestamps. Signals are evaluated only on prefixes ending at each completed candle and entered at the next candle open. LONG candidates are simulated on Spot. SHORT candidates require matching active Swap history, a second independent router confirmation, and supplied historical funding events; otherwise they are blocked.

The runner uses a two-ATR stop distance and delegates fees, adverse slippage, funding cashflows, position sizing, portfolio caps, stop/target handling and ledger reporting to the paper engine. It never contacts OKX, accesses account credentials, or submits Demo/Live orders.

## Research limitations
This is historical OHLCV simulation, not realistic exchange execution. It does not reconstruct order-book depth, variable spreads, market impact, latency, partial fills, liquidation, or intrabar path. Do not interpret results as proof of future profitability. Existing strategy promotion criteria remain unchanged.
