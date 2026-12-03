# Evidence-led crypto trading playbook

Status: research specification only; multi-strategy candidates are paper/backtest only and are not execution authorization.
Scope: OKX spot market, public market data, paper trading only.
Last reviewed: 2026-12-03.

## Objective

Build a repeatable decision process from published empirical research and established systematic-trading practice. Do not copy individual traders' live calls or treat historical performance as a promise of future returns.

## Evidence reviewed

1. **Time-series momentum in crypto.** Borgards (2021), *Dynamic time series momentum of cryptocurrencies*, North American Journal of Economics and Finance 57, 101428. The paper reports evidence of momentum across crypto assets and trading horizons. DOI: https://doi.org/10.1016/j.najef.2021.101428
2. **Momentum after realistic costs.** Han, Kang & Ryu (2024), *Time-Series and Cross-Sectional Momentum in the Cryptocurrency Market: A Comprehensive Analysis under Realistic Assumptions*. The study stresses that transaction costs and daily price fluctuations can erase apparent profits; time-series momentum evidence is stronger than cross-sectional momentum, while losers may rebound sharply. Working paper: https://ssrn.com/abstract=4675565
3. **Technical rules and transaction costs.** Hudson & Urquhart (2019), *Technical trading and cryptocurrencies*, Annals of Operations Research. DOI: https://doi.org/10.1007/s10479-019-03357-1. Historical predictability is not a guarantee of current net profitability.
4. **Trend indicators across horizons.** *Trend-based forecast of cryptocurrency returns* (Economic Modelling, 2023). The study reports price-based signals as more useful at shorter horizons and volume-based information at longer horizons. DOI/page: https://www.sciencedirect.com/science/article/pii/S0264999323001359
5. **Overfitting caution.** *Robust Edge or Backtest Illusion? Out-of-Sample Evidence on Trend-Following Strategies for Bitcoin* (2026). Its central lesson is to separate design, validation and untouched test periods, include costs, and test sensitivity to parameter selection. https://doi.org/10.61996/economy.v4i1.133

## Candidate methods to evaluate (not yet approved for execution)

- Time-series momentum / trend following: test multi-horizon returns and moving-average or breakout confirmation; do not rely on a single indicator.
- Volatility-aware sizing: reduce simulated exposure when realized volatility rises; cap exposure and never use leverage in this spot-paper phase.
- Volume confirmation: test whether volume adds incremental value, especially at slower horizons, rather than assuming it does.
- Mean reversion: isolated RSI/Bollinger candidate; evaluate only in range-bound regimes and keep it separate from trend signals.\n- Donchian breakout: fixed 20-bar breakout with EMA50 trend filter and 10-bar low / EMA20 exit; test false-breakout and gap sensitivity.\n- Funding carry: long Spot + short linear USDT Swap only as a delta-neutral research hypothesis; validate basis, margin, liquidation distance, funding reversals, both-leg fees, slippage and funding timestamps before any paper simulation.
- Exit discipline: predefine invalidation, stop logic, time stop and take-profit logic before evaluating a trade.

## Required validation protocol

1. Use chronological partitions: design, validation, and untouched out-of-sample test. Never tune on the final test period.
2. Include maker/taker fees appropriate to the simulated order type, spread, slippage and conservative fill assumptions.
3. Compare with cash/no-trade and buy-and-hold benchmarks over identical dates.
4. Report net return, max drawdown, Sharpe/Sortino where sample size supports them, profit factor, win rate, turnover, exposure and trade count.
5. Run walk-forward tests across bull, bear and sideways regimes; report each regime separately.
6. Stress costs and parameters. A strategy that only works at one narrow parameter setting fails robustness.
7. Prevent look-ahead bias, survivorship bias, data leakage and unrealistic candle fills.
8. Require a minimum sample and confidence review before any promotion. One profitable backtest is not sufficient.

## Promotion gates (initial conservative defaults; calibrate before use)

- Positive net expectancy after all modeled costs in untouched out-of-sample data.
- Profit factor > 1.15 in aggregate and not materially below 1 in each sufficiently sampled regime.
- Maximum drawdown within a predeclared risk budget.
- Results not dependent on one asset, one month, or one parameter setting.
- Better risk-adjusted behavior than the relevant benchmark, or a clearly documented drawdown-control benefit.
- All tests pass and paper monitoring shows no execution or accounting defects.

These are engineering gates, not a forecast or a promise of profit. Thresholds must be frozen before the final test is run.

## Current project guardrail

New paper BUY entries are disabled by default through `PAPER_ALLOW_BUYS=false`. The mean-reversion and Donchian breakout modules are research-only and are not connected to the live scanner. Funding carry is a public-data watch monitor, not an order strategy. Signals may be observed and alerted; this does not authorize live orders. Do not enable BUY entries until the validation gates are met and a separate review approves the experiment. Existing paper positions should be marked and reconciled separately; do not infer their current PnL from entry notional.

## Learning loop

For each research item, record the hypothesis, source, market/horizon, data period, costs, code version, test split, metrics, limitations and decision (reject / revise / retain for further testing). Promote only rules that survive independent out-of-sample and paper evaluation. Do not silently rewrite past results.
