# Knowledge Update — Spot Trading Research
**Date:** 2026-12-07  
**Scope:** BTC/USDT, ETH/USDT, SOL/USDT; Spot research and Paper Trading only  
**Status:** Research note. Not a live signal, not investment advice, and not authorization for Demo/Live execution.

## 1. Durable lessons from the strategy lab

The latest recorded strategy-lab run used 2,220 completed 1-hour candles per asset (approximately 92.5 days), five candidate strategies, and three chronological out-of-sample windows of 720 candles each.

Recorded evaluation:
- 15 of 15 strategy/asset combinations failed the requirement to produce positive results in all three out-of-sample windows.
- 14 of 15 failed the stressed profit-factor threshold of 1.20.
- 13 of 15 had insufficient trade counts for a reliable conclusion.
- Base cost assumptions were 0.10% fee + 0.05% slippage per side; stressed assumptions were 0.15% fee + 0.15% slippage per side.
- The recorded workflow completed 54/54 tests, but passing software tests does not establish trading edge.

**Conclusion:** No candidate strategy is approved for promotion. Keep all strategies in RESEARCH_ONLY. Do not infer profitability from in-sample performance or a short winning streak.

## 2. Market review lesson (data retrieved 2026-12-06 18:35:59 UTC)

The last synchronized Binance Spot review used completed 5m, 15m, 1h and 4h candles plus a retrieval-time best-bid/best-ask snapshot. The 15m candle then forming was explicitly excluded from confirmation.

At that snapshot:
- ETH showed the strongest short-term watch profile among BTC, ETH and SOL, but did not satisfy a confirmed entry trigger.
- SOL had relative strength on the 1h chart but weaker very-short-term momentum.
- BTC had short-term weakness and remained below key 4h trend references.
- The correct aggregate decision was NO_TRADE; ETH was WATCH only.

Important: the numeric prices and levels in that historical snapshot are stale and must not be reused as current triggers. Refresh market data before any new decision.

## 3. Improved signal-evaluation discipline

1. **Timestamp everything.** Record venue, instrument, retrieval time in UTC and local timezone, interval, and last completed candle.
2. **Exclude incomplete candles.** Intrabar highs/lows are provisional and cannot confirm a breakout.
3. **Use a hierarchy.** Daily regime → 4h structure → 1h trigger → 15m/5m execution refinement. Lower timeframes must not override a materially adverse higher-timeframe regime.
4. **Use consistent indicators.** RSI should use a documented Wilder calculation; EMA/ATR initialization and candle inclusion rules must be consistent across backtests and live analysis.
5. **Require volume and structure.** A breakout needs a completed-candle close, meaningful volume relative to a rolling baseline, and a retest/hold or another predeclared confirmation rule.
6. **Account for market microstructure.** Evaluate bid/ask spread, order-book depth, expected slippage, minimum notional, tick/lot size, and fees on both entry and exit.
7. **Calculate risk before entry.** Define invalidation, stop, target, time stop, position size and net reward:risk before simulating. Initial research threshold remains net reward:risk >= 2:1.
8. **Avoid lookahead and overfitting.** Use chronological splits, untouched holdouts, regime segmentation, and stressed costs. Record rejected signals as well as executed paper trades.
9. **Prefer NO_TRADE when evidence conflicts.** Missing, stale, anomalous, or contradictory data invalidates the setup.

## 4. Research quality upgrades

For future experiments, add:
- Walk-forward evaluation with non-overlapping chronological windows.
- Benchmark comparison against buy-and-hold and a simple trend-following baseline.
- Bootstrap confidence intervals for expectancy and drawdown where sample size permits.
- Sensitivity analysis around fees, slippage, spread, latency and threshold perturbations.
- Per-asset and per-regime results to detect concentration of returns.
- Explicit accounting for multiple testing and strategy-selection bias.
- A minimum trade-count rule established before reviewing results.

A strategy is not ready merely because its backtest is profitable. It must demonstrate repeatable net expectancy across multiple unseen periods and stressed execution assumptions.

## 5. Operational safety state

- Public market data and Paper Trading only.
- No real-money orders, withdrawals, transfers, leverage or margin.
- Keep `OKX_DEMO_EXECUTION_ENABLED=false`, `OKX_DEMO_ORDER_WRITES_ENABLED=false`, and `PAPER_ALLOW_BUYS=false` unless a separate, explicit approval is given after all safety gates.
- Do not change Production Worker, DNS, D1 Production, live configuration, or merge this research branch automatically.
- Do not provision metered Cloudflare resources until billing permissions and cost boundaries are independently verified.

## 6. Next research priorities

1. Refresh synchronized public Spot data for BTC, ETH and SOL before producing another signal.
2. Re-run the same indicator calculations independently and verify candle-close alignment.
3. Expand walk-forward testing and minimum sample-size rules; do not promote any of the current five strategies.
4. Build a paper-trade journal that stores setup, decision timestamp, entry/stop/target, fees, slippage, exit reason and outcome.
5. Review calibration: how often WATCH setups actually trigger, how often breakouts fail, and whether net expectancy remains positive after costs.

**Final status:** Knowledge updated; strategy approval remains NO-GO; execution remains disabled.
