# OKX Spot Trade Decision Protocol

## Status

Research and paper-trading policy only. This protocol does not authorize Demo or Live orders. Current account credentials are not required. Do not connect private trading endpoints.

## Decision output

Every instrument/timeframe review must return exactly one primary state:

- NO_TRADE: evidence is incomplete, stale, conflicting, or risk/reward is inadequate.
- WATCH: setup is developing but the entry trigger has not occurred.
- PAPER_LONG_CANDIDATE: all predeclared gates pass on completed candles; simulate only.
- EXIT_REVIEW: a paper position has reached its predeclared invalidation, stop, target, or time exit.

Never output a confident buy/sell instruction from a single indicator or 24-hour change.

## Data quality gates

Before evaluating a setup:

1. Confirm venue and exact Spot instrument ID.
2. Record data source, retrieval timestamp, timezone, candle interval, and last completed candle.
3. Exclude the currently forming candle.
4. Check missing, duplicate, out-of-order, zero-volume, and anomalous candles.
5. Confirm the quote currency and minimum size/tick constraints from public instrument metadata.
6. If the feed is stale or incomplete, return NO_TRADE.

A market snapshot or 24-hour leaderboard is not enough to define an entry.

## Multi-timeframe process

Use the daily timeframe for broad regime, 4-hour for setup structure, and 1-hour for trigger confirmation. All indicators must use data available at the decision timestamp.

- Daily: trend direction, major swing structure, volatility regime, and distance from long-term trend.
- 4-hour: pullback/breakout structure, support/resistance context, volume confirmation, and invalidation level.
- 1-hour: completed-candle trigger only; no intrabar lookahead.

If daily and 4-hour regimes materially conflict, prefer WATCH or NO_TRADE.

## Entry quality gates

A PAPER_LONG_CANDIDATE requires all of the following:

- Daily/4-hour regime is not classified as high volatility, severe downtrend, or unknown.
- The 4-hour setup is defined before the 1-hour trigger.
- The 1-hour trigger is confirmed on a completed candle.
- Entry, stop/invalidation, target, and time stop are specified before simulation.
- Expected reward-to-risk after fees and slippage is at least 2.0 as an initial research threshold.
- Estimated spread/slippage and liquidity are acceptable for the intended notional.
- No material data-quality or operational warning exists.

Do not chase a large one-day price spike. A high leaderboard rank is a screening clue, not an entry signal.

## Position sizing and capital protection

Use fixed fractional risk sizing, never a fixed coin quantity:

position_size = risk_budget / abs(entry_price - stop_price)

Then reduce the result for estimated fees, slippage, lot size, and liquidity. If the stop distance is too wide or the resulting quantity is below exchange minimums, skip the trade rather than widening risk.

For the existing research reference only:
- Simulated capital reference: 2,000,000 VND.
- Historical paper risk cap: 0.25 USDT per order.
- No leverage; Spot only.
- These are research constraints, not an instruction to invest this amount or a guarantee of safety.

No averaging down, martingale sizing, revenge trades, or increasing risk after losses. Define daily and weekly loss limits before any paper session; on breach, stop and review.

## Exit policy

Every simulated position must have:
- Initial invalidation/stop fixed at entry.
- Profit-taking rule defined before entry.
- Maximum holding period/time stop.
- Exit on regime invalidation if predeclared.
- Fees and slippage applied on both entry and exit.
- Full trade log including rejected setups and reasons.

Never move a stop farther away to avoid realizing a loss.

## Evaluation

For each candidate, report:
- Number of trades and independent market regimes covered
- Net expectancy after all costs
- Profit factor and win/loss distribution
- Maximum drawdown and drawdown duration
- Exposure, turnover, average holding time
- Sharpe/Sortino only with documented return frequency and limitations
- Results by asset, regime, and chronological out-of-sample window
- Stressed cost results
- Benchmark comparison on a risk-aware basis

A small number of profitable trades is not evidence of a durable edge. Do not optimize thresholds on the final holdout. Account for multiple testing and selection bias.

## Current snapshot handling

The available OKX overview snapshot on 2026-12-06 showed 24-hour gains in BTC, ETH, and SOL, with SOL leading the three. The top-gainer list also contained sharp single-day movers. This snapshot alone cannot establish a valid entry because it does not confirm completed multi-timeframe structure, volatility regime, order-book liquidity, or net reward-to-risk. Default decision from that evidence alone: NO_TRADE / WATCH, not chase.

## Safety and authorization

- Public market data and paper simulation only.
- No authenticated account endpoints, no order writes, no transfers, no withdrawals.
- Do not enable Demo or Live execution flags.
- Do not change Production infrastructure or merge this research branch automatically.
- Passing this protocol only qualifies a candidate for further paper observation; it is not a deployment or investment approval.
