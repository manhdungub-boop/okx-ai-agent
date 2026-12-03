# Hybrid Spot/Futures/Funding research evaluation — 2026-12-03

## Scope and safety

- Branch: `feature/spot-signal-paper-telegram-v1`
- Evaluated commit: `e6797b32ec7b18c5ef6dc528ff4f754e075ba110`
- Source: GitHub Actions artifacts generated from OKX public market/history endpoints only.
- No authenticated account API, orders, transfers, withdrawals, or live execution were used.
- All outputs are research / paper-only. Results are not a profitability guarantee.

## CI evidence

The latest branch push at 2026-12-03 15:51 UTC produced successful workflow runs for hybrid signals, backtests, regime router, portfolio engine, portfolio integration, live-trading gate policy, public-market evaluation, funding horizon sensitivity, and Python checks.

## Public signal scan

The public scan evaluated 30 markets with zero market-data failures:
- 15 Futures-short paper candidates
- 1 Spot-long paper candidate
- 14 no-trade outcomes
- Orders submitted: 0
- Execution enabled: false

A candidate is not a trade recommendation. It still requires portfolio state, fresh execution data, cost checks, risk checks, and forward paper validation.

## Historical 4H hybrid backtest

Each instrument was evaluated independently with 900 completed 4H candles, 751 candles in the available funding-history overlap, and 275 realized funding events. The tested interval ran from 2026-07-31 08:00 UTC through 2026-12-03 08:00 UTC. The engine uses closed-candle signals, next-candle-open entries, OHLC stop/target simulation with stop-first tie handling, 0.10% fee per fill, 0.05% slippage per fill, 0.25% risk budget per trade, 10% maximum notional fraction, and a 72-bar maximum holding period.

| Instrument | Net PnL (USDT) | Return | Trades | Win rate | Profit factor | Max drawdown |
|---|---:|---:|---:|---:|---:|---:|
| BTC-USDT | +0.7865 | +0.0787% | 11 | 36.36% | 1.0483 | 0.7979% |
| ETH-USDT | -6.4565 | -0.6457% | 15 | 33.33% | 0.7518 | 0.9935% |
| SOL-USDT | -15.0856 | -1.5086% | 14 | 21.43% | 0.4862 | 1.6090% |

Interpretation:
- BTC is only marginally positive in this sample; its profit factor is close to 1 and is not robust evidence of an edge.
- ETH and SOL are net negative after modeled costs.
- All three samples are too small for deployment decisions and are not a combined portfolio backtest.
- Backtests still have known limitations: OHLC cannot reveal intrabar path, and order-book impact, spread variation, partial fills, latency, funding schedule changes, margin/liquidation mechanics, and taxes are not fully modeled.

## Funding carry evaluation

The public funding universe report examined 20 swap instruments. All 20 remained `NO_TRADE`.

For BTC, ETH, and SOL carry candidates, the current market microstructure snapshots did not pass the estimated net-return and stressed-basis checks. For the 24-hour horizon, modeled round-trip two-leg fees/slippage were 0.60% before basis stress, while projected funding based on historical medians was far smaller. Current funding was negative for SOL and ETH in the captured snapshot. These are point-in-time estimates, not guaranteed future funding.

## Decision and next gates

1. Do not enable live execution or increase leverage.
2. Keep all hybrid strategies in paper mode.
3. Improve validation with walk-forward / out-of-sample periods and a combined portfolio simulation that enforces shared capital, correlated exposure, and daily/weekly loss limits.
4. Add order-book spread/depth and stressed basis to every candidate's entry and exit cost model.
5. Reassess funding only after forward settlement observations confirm the model; do not extrapolate historical median funding as a promise.
6. Preserve Production, DNS, default branch, and production data unchanged.

Current decision: **NO-GO for live trading**. Continue research and paper validation only.
