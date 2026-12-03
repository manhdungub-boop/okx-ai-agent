# Expert Research Note: Basis, Momentum, Funding Windows, and Signal Attribution
**Date:** 2026-12-03  
**Branch:** feature/funding-rate-paper-v1  
**Scope:** Public market data and isolated Paper Trading only. No private endpoints, account data, API keys, leverage, transfers, or live orders.

## Executive summary

Recent empirical work supports a disciplined factor-research approach rather than adding more indicators indiscriminately.

1. In a 2017-2021 cross-section of major cryptocurrency futures, basis was reported as the strongest predictor of cross-sectional futures returns. Momentum-related premium was weaker and the basis-momentum premium disappeared after controlling for the basis factor.
2. A 2025 study of risk-managed cryptocurrency momentum reports higher average weekly returns and Sharpe ratios when momentum exposure is scaled by risk. This is a distinct sample and methodology; it does not contradict the first study. It suggests momentum's usefulness may depend on risk sizing and market state.
3. A 2025-2026 microstructure study using 26 venues and 812 symbols reports time-varying funding-market integration and intraday spread seasonality. It reports spreads peaking around two hours after standard settlement times in its sample. This is not proof that OKX has the same pattern; it is a reason to measure OKX directly.
4. Research on perpetual contracts finds funding mechanics can affect spot liquidity and quoted spreads, particularly around settlement periods. Funding events therefore require time-varying execution-cost assumptions.

## Evidence and limits

### Basis and momentum are not independent alpha by default

The 2023 *Journal of Futures Markets* study "An empirical investigation on risk factors in cryptocurrency futures" examines major crypto assets from 2017 to 2021. It reports statistically significant basis and basis-momentum patterns, but the momentum-induced premium is not statistically powerful and the basis-momentum premium disappears after accounting for basis. Daily factor returns were stronger than weekly returns; monthly returns were not significant.

**Implication:** In the OKX research system, measure basis and momentum as separate features and run incremental attribution:
- basis-only;
- momentum-only;
- basis + momentum;
- risk-managed momentum;
- benchmark with no signal.

Do not assume that a combined score adds independent information. Test whether momentum improves net OOS performance after basis, costs, and risk controls.

### Risk-managed momentum is a hypothesis, not a universal rule

Ao Yang's 2025 *Finance Research Letters* study, "Cryptocurrency market risk-managed momentum strategies", applies volatility/risk scaling to crypto momentum. The abstract reports improved average weekly returns and annualized Sharpe in its tested sample. Results are specific to the study's universe, period, and implementation and do not establish a live edge on OKX.

**Implication:** If momentum is tested, pre-register a transparent volatility-scaling rule and compare it against unscaled momentum. Avoid fitting a sophisticated regime model before a simple volatility-targeted baseline has demonstrated robust OOS improvement.

### Funding settlement and market quality vary intraday

A 2026 temporal microstructure study analyzes 9.1 million hourly observations across 26 exchanges and 812 symbols from November 2025 to January 2026. It reports time-varying funding-market integration and statistically significant intraday spread patterns, with spreads peaking approximately two hours after standard settlement times in its sample. A separate Cornell-affiliated study of perpetual contracts reports a U-shaped pattern in spot market quality over funding cycles and wider quoted spreads alongside increased informed trading around funding periods.

**Implication:** Do not hard-code a universal "avoid exactly at settlement" rule based on another study's venues. Capture OKX quote/spread observations relative to each instrument's actual settlement timestamp, then test pre-registered event windows (for example, -2h to 0, 0 to +2h, +2h to +4h) against matched non-event control windows. Account for variable funding intervals.

### Perpetual basis is a risk state, not a guaranteed convergence trade

Research on perpetual futures and basis risk finds capital-constrained arbitrage and speculative demand can move futures away from spot. Funding helps align prices but does not guarantee convergence at the time or price needed to exit.

**Implication:** Carry results must include basis PnL and executable close costs. Keep a basis-widening stress test even when the funding receipt is positive.

## Proposed OKX research protocol

### 1. Point-in-time feature panel

For each eligible instrument and scan timestamp, append:
- UTC observation time and instrument ID;
- raw current/next funding rates with their exact settlement timestamps;
- native settlement interval and normalized 8-hour equivalent for cross-instrument comparison;
- mark, index where available, spot mid, swap bid/ask, spot bid/ask;
- basis in bps, short-horizon returns and volatility estimates;
- quote volume and depth snapshots where available;
- event-time offset to the next funding settlement;
- data freshness, missingness and scanner rejection reason.

Never normalize by multiplying a forecast rate by an assumed interval. Use the actual rate's associated settlement interval and preserve raw fields.

### 2. Separate, pre-registered hypotheses

Evaluate each sleeve independently:
- **Carry:** matched Spot-long / Perpetual-short with event-aligned funding cash flows.
- **Basis:** cross-sectional or time-series basis signal, with explicit convergence-risk and executable exit assumptions.
- **Momentum:** simple, transparent time-series/cross-sectional momentum.
- **Risk-managed momentum:** same signal with a pre-registered volatility scaling rule.
- **Combined model:** only after standalone results exist; measure incremental OOS contribution and correlation.

Keep each sleeve's ledger, capital budget, turnover, costs and drawdown separate. Do not combine PnL to hide a failing sleeve.

### 3. Event-window execution analysis

For every funding event, collect quotes before and after settlement. Compare event windows with matched control windows by instrument, time of day, volatility and liquidity. Report median and tail spread, quoted depth, mark-to-executable gap and adverse slippage. Treat top-of-book data as a limited capacity proxy; do not claim fill capacity without depth-aware simulation.

### 4. Risk and performance reporting

Report net and gross returns, basis PnL, funding PnL, spot/swap price PnL, fees, spread, slippage, turnover, holding time, maximum drawdown, expected shortfall/CVaR, adverse excursion, and concentration. Use block-bootstrap confidence intervals or other dependence-aware methods where appropriate. Record every strategy variant and all failed trials.

### 5. Promotion gates

- No historical backtest until timestamp coverage, funding history pagination and instrument metadata are audited.
- No look-ahead: feature values must have been observable at the decision timestamp.
- Freeze the universe, feature definitions, rebalance schedule, costs and risk limits before the untouched OOS test.
- Require walk-forward/untouched OOS and prospective Paper results; correct for multiple testing.
- Require at least three months of prospective Paper observations across more than one regime with positive net returns after conservative costs and acceptable tail risk.
- Research results do not authorize real orders.

## Current decision

- Keep current Spot and cash-and-carry Funding sleeves Paper-only.
- Keep order-writing, leverage and private-account access disabled.
- Preserve strict scanner filters; no candidate is an acceptable outcome.
- Next engineering priority: append-only OKX point-in-time observations and event-window quote capture, then separate basis and risk-managed momentum baselines.
- Do not change live code or loosen thresholds based on cross-exchange studies.

## References

1. "An empirical investigation on risk factors in cryptocurrency futures" (2023), *Journal of Futures Markets*. https://doi.org/10.1002/fut.22425
2. Ao Yang (2025), "Cryptocurrency market risk-managed momentum strategies", *Finance Research Letters*. https://doi.org/10.1016/j.frl.2025.107879
3. "Temporal Dynamics of Market Microstructure in Cryptocurrency Perpetual Futures" (2026), *Journal of Risk and Financial Management*. https://www.mdpi.com/2227-7072/14/5/103
4. Qihong Ruan and Artem Streltsov, "Perpetual Futures Contracts and Cryptocurrency Market Quality", SSRN working paper, revised June 2025. https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4218907
5. Will Gornall, Martin Rinaldi and Yizhou Xiao (2025 revision), "Perpetual Futures and Basis Risk: Evidence from Cryptocurrency", SSRN working paper. https://papers.ssrn.com/sol3/papers.cfm?abstract_id=5036933
6. "The Two-Tiered Structure of Cryptocurrency Funding Rate Markets" (2026), *Mathematics*. https://doi.org/10.3390/math14020346

**Evidence caveat:** The studies use different exchanges, periods, universes and methods. Some are working papers. They motivate hypotheses and measurement design; they do not establish an exploitable OKX strategy or guarantee future returns.
