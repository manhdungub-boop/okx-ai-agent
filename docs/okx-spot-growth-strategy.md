# OKX Spot growth strategy — staged implementation

## Objective
Build a disciplined portfolio process that may compound an account over time without assuming that returns are guaranteed. The only operational exchange is OKX, and the only initial instrument type is Spot crypto quoted in USDT.

## Stage 1 — Public-data signal validation
- Consume only OKX public Spot instruments, tickers, and completed 1H candles.
- Exclude non-crypto categories, stablecoin base assets, leveraged tokens, stale candles, malformed data, and insufficient-liquidity markets.
- Use EMA(20/50), RSI(14), MACD(12/26/9), and ATR(14) as a baseline, not as a claim of predictive edge.
- Record every signal with candle timestamp, price, indicators, and reason. No authenticated API calls.

## Stage 2 — Virtual portfolio rules
- `PAPER_ALLOW_BUYS=false` by default; enabling it is only for a paper ledger, never for OKX orders.
- Risk budget per virtual trade: 0.25% of equity.
- Stop distance: 2 x ATR at entry; position size is capped by risk budget, available cash, 10% position notional, and 20% gross exposure.
- Maximum simultaneous virtual positions: 2.
- Daily loss stop: 1%; peak drawdown stop: 5%.
- Missing/invalid marks, corrupted ledger, invalid risk limits, or stale market data block new entries.
- Existing positions are not silently liquidated by the risk halt; the halt blocks new entries and requires an explicit review.

## Stage 3 — Evidence before any Demo test
- At least 30 distinct completed UTC-day paper sessions and at least 30 closed trades for each candidate strategy.
- Positive net expectancy and profit factor >= 1.20 after conservative fees and slippage.
- Maximum peak drawdown <= 5%.
- Positive out-of-sample results and positive results in every chronological walk-forward window.
- Stress tests for higher fees, slippage, gaps, stale data, partial market scans, and missing marks.
- No parameter tuning on the same period used to claim out-of-sample performance.

## Stage 4 — OKX Demo, separately gated
Only after Stage 3, test the OKX Demo environment with a dedicated Demo key. The key must be confirmed as Demo-only, and its permissions must be the minimum required. Withdrawals and transfers remain unavailable. Test idempotency, order state reconciliation, partial fills, cancellation, restart recovery, rate limits, and emergency stop. No real-money orders.

## Stage 5 — Real-money release is not automatic
A separate explicit approval, independent security review, verified cost boundaries, rollback plan, and a complete live gate are required. The current branch must never enable live trading or production deployment.

## Important limitations
A technical signal is not a proven edge. Backtests can be biased by survivorship, regime selection, execution assumptions, spread, market impact, and latency. A 30-day observation gate is a minimum operational checkpoint, not proof of long-term profitability.
