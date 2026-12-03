# Expert Research Update: Funding Carry, Relative Value, and Evaluation Discipline
**Date:** 2026-12-03  
**Scope:** OKX public market data, research and Paper Trading only. No account access, private endpoints, API keys, leverage, or live orders.

## Executive conclusion

Do not treat a positive funding rate or a high annualized funding print as a standalone buy signal. The expected return of a spot-long / perpetual-short carry position must include executable entry and exit costs, spot-perpetual basis changes, funding sign changes, funding interval changes, liquidity, hedge mismatch, and venue/margin tail risk. Current scanner output of zero qualifying candidates is a valid no-trade result.

The peer-reviewed 2026 *Management Science* paper "Crypto Carry" (Schmeling, Schrimpf, Todorov; DOI 10.1287/mnsc.2024.05069) finds crypto futures carry can become very large and volatile. The authors attribute it partly to leveraged trend-chasing demand and limits to arbitrage capital caused by regulatory and margin frictions. This is important because high carry can be compensation for constrained capital and risk, not a free arbitrage.

A separate 2026 independent research note, "Crypto Carry: The Funding-Rate Cross-Section, Net of Costs and the Liquidation Tail" (Bryan Vine, June 16, 2026), reports that its single-asset funding-level cash-and-carry result decayed and turned negative by 2026 in its sample, while a cross-sectional long-low-funding / short-high-funding perpetual factor showed a modest positive purged walk-forward OOS Sharpe (0.39). This is a single independent research project, not peer-reviewed confirmation and not evidence that the same effect exists on OKX. Treat it as a hypothesis for replication, not a production signal.

Research on backtest evaluation (Arian, Mobarekeh and Seco, *Knowledge-Based Systems*, 2024, DOI 10.1016/j.knosys.2024.112477) finds combinatorial purged cross-validation can reduce overfitting more effectively than ordinary walk-forward in its controlled experiments. This does not make CPCV universally sufficient; it supports adding leakage controls and multiple-testing correction alongside time-ordered prospective testing.

## New strategy hypothesis to test separately

**Cross-sectional perpetual funding relative-value (research-only):**
- Rank matched, liquid USDT-margined perpetual contracts by funding rate normalized to the exact settlement interval.
- Form a dollar-neutral paper portfolio that is long the lower-funding group and short the higher-funding group, subject to market-neutrality and liquidity constraints.
- Attribute PnL separately to funding receipts/payments, relative price movement, basis, spread, fees, slippage, and turnover.
- This is not the existing spot-long / perpetual-short cash-and-carry strategy. It has directional/relative-price and crowding risk and may lose even when funding differentials are positive.
- Do not infer a trade from a single funding snapshot. Require stable rank persistence across multiple observations and timestamp-aligned realized funding events.
- Start with BTC/ETH/SOL or another pre-registered liquid universe only if the same rule is applied consistently; do not expand the universe after seeing results.

## Implementation and validation requirements

1. **Separate strategy sleeves.** Keep (a) spot-long/perp-short carry and (b) cross-sectional perpetual relative-value as distinct ledgers, metrics, and risk budgets. Never blend their returns to hide a losing sleeve.
2. **Point-in-time data.** Persist each observation timestamp, exchange funding timestamp, rate field (fundingRate vs nextFundingRate), settlement interval, mark/index/spot prices, bid/ask, volume, instrument metadata, and data freshness. Never pair a forecast rate with the wrong settlement event.
3. **Realistic execution.** Simulate all required fills at executable bid/ask with adverse slippage. Include fees on every leg, spread, market impact proxy, funding settlement, basis PnL, and exit costs. Report breakeven funding and breakeven holding period.
4. **Funding normalization.** Compare rates only after normalizing to the actual interval and a common horizon. Preserve raw rate and interval fields for audit; do not assume every instrument settles every eight hours.
5. **Risk decomposition.** Track gross and net PnL, funding PnL, basis PnL, residual price PnL, fees, slippage, turnover, maximum drawdown, expected shortfall/CVaR, concentration, and adverse excursion. Model funding reversal, basis widening, spread widening, thin depth, missing data, and interrupted execution.
6. **Robustness.** Freeze the universe and rules before evaluation. Use chronological train/validation/test separation, purging/embargo where labels overlap, CPCV/PBO/Deflated Sharpe where statistically appropriate, block bootstrap confidence intervals, and a prospective untouched paper period. Correct for every strategy/parameter/universe variant tried.
7. **No false precision.** Publish sample sizes, dates, missingness, costs, assumptions, benchmark, confidence intervals, and all failed variants. A high Sharpe with tiny or serially correlated returns is not sufficient; economic net return and tail risk must also be acceptable.
8. **Prospective gate.** Do not promote a sleeve based on backtest alone. Require at least three months of prospective paper observations across more than one market regime, positive net returns after conservative costs, stable drawdown and tail metrics, and results that survive pre-registered robustness tests. The earlier research policy's proposed net Sharpe and fold thresholds remain research gates, not guarantees.

## Decision for the current system

- Keep current Spot and funding cash-and-carry strategies Paper-only.
- Keep all real-order and leverage flags disabled.
- Keep the scanner's current strict filters; zero candidates means no trade.
- Next engineering task should be a separate, auditable cross-sectional funding dataset and paper evaluator, not a modification of the existing cash-and-carry signal.
- Before implementing the new sleeve, collect a historical/public data sample and confirm OKX endpoint coverage, timestamps, funding-history pagination, and executable quote quality. If adequate historical data cannot be obtained, run prospective data collection first rather than fabricate a backtest.

## Sources

1. Schmeling, M., Schrimpf, A., Todorov, K. (2026). "Crypto Carry." *Management Science*. DOI: https://doi.org/10.1287/mnsc.2024.05069  
   Publisher page: https://pubsonline.informs.org/doi/10.1287/mnsc.2024.05069
2. Vine, B. (2026-06-16). "Crypto Carry: The Funding-Rate Cross-Section, Net of Costs and the Liquidation Tail." Independent research note; methodology and results require independent replication. https://bryanvine.github.io/alpha-research/paper2.html
3. Arian, H., Mobarekeh, D. N., Seco, L. (2024). "Backtest overfitting in the machine learning era: A comparison of out-of-sample testing methods in a synthetic controlled environment." *Knowledge-Based Systems*. DOI: https://doi.org/10.1016/j.knosys.2024.112477
4. Bank for International Settlements (2023). "Crypto carry", BIS Working Paper 1087. https://www.bis.org/publ/work1087.htm

**Evidence caveat:** The INFORMS paper is peer-reviewed and concerns futures basis/carry broadly. The cross-sectional funding strategy result is from one independent research note and is only a testable hypothesis. Neither source establishes profitability on OKX today.
