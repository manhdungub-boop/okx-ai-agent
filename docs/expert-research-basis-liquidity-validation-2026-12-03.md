# Expert Research Note: Basis, Funding Windows, Liquidity, and Backtest Selection
**Date:** 2026-12-03  
**Branch:** feature/funding-rate-paper-v1  
**Scope:** Public OKX market data and isolated Paper Trading research only. No private endpoints, account data, API keys, leverage, transfers, or live orders.

## Executive decision

The strongest actionable lesson from current research is not a new indicator. It is to treat perpetual funding strategies as joint **carry + basis + execution + liquidity + tail-risk** systems. A positive funding payment can be overwhelmed by basis movement, adverse execution, funding reversal, or liquidity deterioration. A high annualized carry estimate is not a profit forecast.

The existing OKX scanner's zero qualifying candidates remains a valid no-trade result. Do not lower filters to manufacture activity. The existing cash-and-carry sleeve and any future cross-sectional perpetual sleeve must have separate datasets, ledgers, performance reports, and pre-registered hypotheses.

## Evidence and what it means

### 1. Crypto carry is volatile and constrained-arbitrage compensation

Schmeling, Schrimpf and Todorov, "Crypto Carry", *Management Science* (published online May 6, 2026), document that crypto futures carry can at times exceed 40% annualized and varies substantially. Their explanation combines leveraged trend-chasing demand with limited arbitrage capital due to regulatory and margin frictions.

**System implication:** High carry may signal crowding, leverage demand, and constrained arbitrage capacity. Treat it as a risk state, not a free yield. A scanner should report raw carry, interval-normalized carry, basis, and liquidity separately rather than rank by annualized funding alone.

### 2. Perpetual funding does not guarantee basis convergence

Gornall, Rinaldi and Xiao, "Perpetual Futures and Basis Risk: Evidence from Cryptocurrency" (SSRN working paper, revised May 2025), study how capital-constrained arbitrage and speculative demand can move futures away from spot. Their work frames funding as a mechanism designed to help align prices, not a guarantee of convergence at a trader's required exit time.

He, Wang and Zhang, "A Shared Template Without Shared Feedback: Funding Rates in Cryptocurrency Perpetual Futures" (SSRN working paper, revised September 2026), propose a model in which the funding rule, trader constraints, liquidation and liquidity jointly determine whether the funding mechanism actually corrects basis. Their evidence uses Binance USDT perpetuals; it is not direct OKX evidence and is not peer-reviewed confirmation.

**System implication:** Track mark-to-spot basis through the entire simulated holding period. Include basis PnL in the ledger and stress a widening basis even when funding remains positive. Never assume funding receipt implies the two legs can be closed near entry prices.

### 3. Funding windows can coincide with worse market quality

Ruan and Streltsov's research on perpetual contracts and market quality finds liquidity effects are time-varying around funding windows; their work reports wider quoted spreads and higher informed trading around funding periods in the studied sample.

**System implication:** Current top-of-book spread is not enough. Store pre-settlement and post-settlement quote observations, and avoid assuming a static spread/slippage estimate is valid through the funding event. The paper scanner should use conservative adverse execution assumptions and later compare them with observed quote changes.

### 4. Liquidation loss is a joint mark-price and executable-depth problem

A 2026 study, "Delayed Marks, Funding Memory, and Forecasting Liquidation-Tail Risk in Crypto Perpetual Futures", models the interaction of funding, mark-price observation and executable depth. Its operational lesson is that a mark-price threshold and the actual price available to close a position are not interchangeable.

**System implication:** Even though this project does not use leverage or live orders, the paper simulator should model stressed exit liquidity and adverse mark-to-executable gaps. Do not interpret mark price as an executable fill price.

### 5. Backtest selection bias can survive familiar validation labels

Bailey et al.'s Probability of Backtest Overfitting and Deflated Sharpe Ratio frameworks address the risk of selecting a strategy after many trials. A 2026 SSRN working paper, "Beyond Accuracy: A Validation Framework for Machine Learning in Cryptocurrency Trading", further reports that some common PBO threshold choices can fail to detect planted signals or can pass signal-free series, depending on design. This is a working paper, not a settled universal verdict; its useful lesson is that a metric is not a substitute for sound experimental design.

**System implication:** Record the full experiment count and all failed variants. Freeze rules before evaluation, use chronological untouched test periods, report uncertainty and dependence-aware statistics, and require prospective Paper results. Do not use one PBO threshold, one Sharpe ratio, or one backtest as a promotion gate.

## Research upgrades to the OKX agent

### A. Data capture before new strategy logic

Create an immutable observation row for every eligible instrument and scan:
- observation timestamp in UTC;
- instrument ID and instrument metadata version;
- raw fundingRate, fundingTime, nextFundingRate, nextFundingTime;
- actual interval in hours and rate field selected for the next settlement;
- mark, index (if available), Spot mid, bid, ask and quoted spread;
- 24-hour quote volume and, when available, order-book depth at fixed bps bands;
- scanner decision, rejection reason, and all configured thresholds;
- source response time, freshness, and missing-data flags.

Store observations as append-only records. A latest-state JSON file alone is not sufficient for a historical study.

### B. Separate return components

For each paper position, report:
- funding cash flow by actual settlement event;
- Spot leg price PnL;
- Swap leg price PnL;
- basis change PnL;
- fees on each fill;
- spread and slippage on each fill;
- residual hedge mismatch;
- gross PnL, net PnL and capital usage;
- maximum adverse excursion, drawdown and expected shortfall.

Do not annualize a single predicted funding payment into an expected return without a holding-period and event-count model.

### C. Event-window execution stress test

For each simulated entry and exit, compare at least:
1. ordinary observed spread/slippage;
2. conservative adverse spread and slippage;
3. funding-window spread expansion;
4. basis widening at exit;
5. one missed or delayed exit observation;
6. missing/stale quote data (must fail closed rather than use stale prices).

If order-book depth is unavailable, label the result as a top-of-book approximation and apply a conservative size cap. Do not claim capacity.

### D. New cross-sectional funding hypothesis remains separate

A potential long-low-funding / short-high-funding perpetual portfolio is not the same as spot-long/perpetual-short cash-and-carry. It has relative-price, crowding, beta and short-squeeze risk. Before testing:
- pre-register the eligible universe and rebalance schedule;
- normalize rates to the exact settlement interval;
- rank using only information available at the observation timestamp;
- use equal-risk or capped dollar-neutral weights, not weights selected after seeing returns;
- include both legs' execution costs and turnover;
- evaluate beta, sector/asset concentration and factor exposures;
- compare against simple market-neutral and buy-and-hold benchmarks;
- keep it in a distinct paper ledger.

### E. Decision gates

- **Data gate:** no backtest until timestamp coverage, missingness, history pagination and instrument metadata are audited.
- **Model gate:** no look-ahead; rates and settlement times paired exactly; costs charged at executable sides.
- **Robustness gate:** frozen rules, all trials recorded, chronological OOS, purging/embargo where needed, dependence-aware uncertainty, and multiple-testing controls.
- **Prospective gate:** at least three months of untouched Paper observations across more than one regime, with positive net returns after conservative costs and acceptable drawdown/tail risk.
- **Release gate:** none of this authorizes real orders. Any future change in execution scope requires a separate explicit decision and safety review.

## Current recommendation

1. Keep the existing Spot signal and funding cash-and-carry systems Paper-only.
2. Keep all order-writing, leverage and private-account access disabled.
3. Preserve strict scanner filters. Zero candidates is preferable to a false-positive trade.
4. Next engineering work should prioritize append-only public market observations and funding-history alignment, then an event-window execution stress harness.
5. Do not implement a new strategy or alter production based solely on these papers.

## References

1. Maik Schmeling, Andreas Schrimpf, Karamfil Todorov (2026), "Crypto Carry", *Management Science*. https://doi.org/10.1287/mnsc.2024.05069
2. Will Gornall, Martin Rinaldi, Yizhou Xiao (2025 revision), "Perpetual Futures and Basis Risk: Evidence from Cryptocurrency", SSRN working paper. https://papers.ssrn.com/sol3/papers.cfm?abstract_id=5036933
3. Sicheng He, Shirui Wang, Tianyang Zhang (2026 revision), "A Shared Template Without Shared Feedback: Funding Rates in Cryptocurrency Perpetual Futures", SSRN working paper. https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6185958
4. Qihong Ruan, Artem Streltsov (2024 draft), "Perpetual Contracts and Market Quality: Evidence from Cryptocurrencies". https://qihongruan.github.io/papers/perpetuals-compressed.pdf
5. "Delayed Marks, Funding Memory, and Forecasting Liquidation-Tail Risk in Crypto Perpetual Futures" (2026), *Forecasting*. https://www.mdpi.com/2571-9394/8/5/76
6. David H. Bailey, Jonathan M. Borwein, Marcos López de Prado, Qiji Jim Zhu (2017), "The Probability of Backtest Overfitting". https://doi.org/10.21314/jcf.2016.322
7. David H. Bailey, Marcos López de Prado (2014), "The Deflated Sharpe Ratio: Correcting for Selection Bias, Backtest Overfitting and Non-Normality". https://doi.org/10.2139/ssrn.2460551
8. Jaewook Kim (2026), "Beyond Accuracy: A Validation Framework for Machine Learning in Cryptocurrency Trading", SSRN working paper. https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6508779

**Evidence limitations:** Several sources above are working papers or studies using other exchanges. They motivate controls and hypotheses; they do not establish that any strategy is profitable on OKX. Results must be independently reproduced using point-in-time OKX data.
