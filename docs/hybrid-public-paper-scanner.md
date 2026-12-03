# Hybrid Public Paper Scanner

`hybrid_paper_scan.py` scans the top eligible OKX Spot-USDT markets using public market data only.
- Spot trend/range candidates are evaluated on completed Spot candles.
- A Futures short candidate is accepted only when a matching live `BASE-USDT-SWAP` exists, the same downtrend rules confirm on completed Swap candles, and the current public funding rate is available.
- Missing swap, Spot/Swap disagreement, missing funding or market-data errors fail closed to NO_TRADE or a recorded market failure.
- The report explicitly records `PAPER_SIGNAL_ONLY`, `orders_submitted=0`, `execution_enabled=false`, and `account_api_used=false`.

Funding is recorded for context, not treated as a profitability guarantee or a complete funding forecast. This scanner does not yet model spread, basis, depth, fees, slippage, order-book impact or position state, and is not eligible for live execution. Its output is signal evidence, not a backtest or a completed Paper trade.