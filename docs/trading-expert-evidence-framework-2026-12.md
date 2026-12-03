# Research an evidence-based trading decision framework to improve an OKX crypto…

**Question:** Research an evidence-based trading decision framework to improve an OKX crypto research agent that is restricted to public/read-only market data and paper trading only. Cover (1) robust evidence from peer-reviewed finance/economics research on time-series momentum/trend following, cross-sectional momentum, funding-rate/carry trades, basis convergence, volatility targeting, liquidity and transaction costs, and market microstructure in crypto/perpetual futures; (2) which signals have evidence of persistence versus common backtest artifacts; (3) risk management: position sizing, volatility scaling, drawdown limits, correlated exposure, tail risk, liquidation risk even in paper modeling, and regime filters; (4) rigorous validation: walk-forward, purged/embargoed time-series CV where relevant, multiple-testing/data-snooping controls, benchmark comparisons, out-of-sample and realistic fees/slippage/funding settlement; (5) translate findings into concrete, conservative requirements for a Spot-long + linear USDT perpetual short funding-carry paper strategy and a separate Spot signal paper strategy. Distinguish peer-reviewed evidence from practitioner heuristics. Avoid giving a live buy/sell recommendation or assuming returns. Recommend explicit go/no-go gates, minimum evidence thresholds, and metrics to report. Prioritize studies from 2018-2026 for crypto-specific work while including seminal foundational papers where essential. Provide a structured synthesis with citations and note limitations.

# Evidence-Based **Trading Decision Framework** for a Read-Only, Paper-Only Crypto Research Agent

The literature converges on a narrow, uncomfortable conclusion: most apparent crypto alpha is an artifact of execution assumptions, evaluation-window reuse, and search intensity, not signal quality [[1.1]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/) [[2.1]](https://consensus.app/papers/zhu-cai-artificial-intelligence-in-equity-and-crypto/w:b259e677-8b5d-436c-b887-bd1d1ee871e1/) [[1.2]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/). A defensible framework therefore treats **cost realism, validation discipline, and risk governance** as the primary design objects, with signals as the last thing admitted.

## Evidence on Signals and Their Persistence

Time-series momentum and trend following have the strongest cross-asset pedigree, with volatility-scaled multi-asset implementations and two-century persistence documented in traditional markets [[3.1]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/) [[3.2]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/) [[3.3]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/). In crypto, momentum effects are pronounced but regime-dependent [[3.4]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/), and cross-sectional statistical arbitrage appears feasible only subject to efficient execution and shorting [[4.1]](https://consensus.app/papers/fang-ventre-cryptocurrency-trading-a-comprehensive-survey/w:c9cb7109-248f-4b9a-8a25-06209c16d08d/). The funding-carry trade has the cleanest theoretical grounding: perpetuals are not guaranteed to converge to spot, and deviations from no-arbitrage prices in crypto are larger than in traditional FX, comove across currencies, and diminish over time [[5.1]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/) [[5.2]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/). Longing spot against short perpetuals is consistent with arbitrage direction because perpetuals trade rich to theoretical value across most of the recent sample [[5.3]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/) [[5.4]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/), though limits to arbitrage remain significant [[5.5]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/).

Persistence evidence is much weaker than headline backtests suggest. Technical rules showed significant predictability across five rule families and survived multiple-hypothesis adjustment in-sample, yet produced **no out-of-sample predictability for Bitcoin** [[6.1]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/) [[6.2]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/) [[6.3]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/). Session-based momentum/reversal rules generated favorable realized Sharpe and drawdown versus buy-and-hold, but paired bootstrap tests were insignificant and Hansen's SPA test failed to reject the null after searching 300 cutoff–strategy combinations [[7.1]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/) [[7.2]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/); the BTC rule selected in training underperformed buy-and-hold in the holdout [[7.3]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/). Cross-sectional factor discovery can produce strong out-of-sample numbers (44.55% annualized, Sharpe 1.55 after 5bp one-way cost) but the alpha concentrates in small, liquidity-scarce tokens and is capacity-constrained [[8.1]](https://consensus.app/papers/huang-fan-from-hypotheses-to-factors-constrained-llm-agents/w:14a04245-b66e-4b32-a072-c3a374fd4a88/) [[8.2]](https://consensus.app/papers/huang-fan-from-hypotheses-to-factors-constrained-llm-agents/w:14a04245-b66e-4b32-a072-c3a374fd4a88/).

Net-of-cost performance under different fee rates (equalweighted). [[8]](https://consensus.app/papers/huang-fan-from-hypotheses-to-factors-constrained-llm-agents/w:14a04245-b66e-4b32-a072-c3a374fd4a88/)

*How to read: Each line is a different fee rate applied to the same equal-weighted portfolio; the vertical axis is cumulative net performance and the horizontal axis is time. Steeper lines mean better net performance, and the spread between lines shows how much cost assumption alone changes the result.*
**Figure 1:** Net-of-cost performance across fee-rate assumptions

## Risk Management and Regime Conditioning

Volatility-scaled position sizing and adaptive exits are the best-supported risk controls. Volatility-calibrated trailing stops improve downside protection in trend following [[3.5]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/), and asymmetric long/short capital allocation grounded in crypto's positive drift produced a 2.41 Sharpe with −12.7% max drawdown across 150+ pairs [[3.6]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/) [[3.7]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/). Conditioning strategy formation on current risk, with persistent high-frequency governance between revisions, beat an otherwise identical post-hoc risk variant (Sharpe 2.98 vs 2.79) [[9.1]](https://consensus.app/papers/su-luo-swingguard-riskconditioned-multiagent-swing/w:2e0d1844-909a-40f0-9153-8518489baf0f/) [[9.2]](https://consensus.app/papers/su-luo-swingguard-riskconditioned-multiagent-swing/w:2e0d1844-909a-40f0-9153-8518489baf0f/). A decoupled second-level risk model that triggers protective intervention independent of the slow trading loop improved tail-risk handling [[10.1]](https://consensus.app/papers/kurban-luo-webcryptoagent-agentic-crypto-trading-with-web/w:548d6e66-8c0d-49ef-8c58-07a80996068c/) [[10.2]](https://consensus.app/papers/kurban-luo-webcryptoagent-agentic-crypto-trading-with-web/w:548d6e66-8c0d-49ef-8c58-07a80996068c/).

Exit logic is the least-justified component of most systems, and systematic calibration favors tighter loss limits, earlier profit capture, and closer trailing protection [[11.1]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/) [[11.2]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/). Regime instability is the core problem: fixed single strategies show substantial instability across windows and symbols, while selection-based adaptation and ensemble aggregation improve risk-adjusted reliability [[12.1]](https://consensus.app/papers/cai-zhang-an-empirical-analysis-of-a-multistrategy/w:fddc26ce-39ad-4e82-8a3c-ad0fde7f8ec6/) [[12.2]](https://consensus.app/papers/cai-zhang-an-empirical-analysis-of-a-multistrategy/w:fddc26ce-39ad-4e82-8a3c-ad0fde7f8ec6/). For paper modeling specifically, liquidation must be simulated explicitly — leverage, funding settlement, and margin mechanics are venue-specific and are not captured by price-only simulation [[1.3]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/) [[5.6]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/).

| Control | Evidence status | Conservative setting for paper agent |
|---|---|---|
| Volatility targeting | Supported (trend, multi-asset) [[3.2]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/) | Scale to realized vol; cap gross at 1× |
| Trailing stops | Supported, crypto-calibrated [[3.5]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/) | ATR-based, tighter than defaults [[11.2]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/) |
| Drawdown limit | Practitioner heuristic | Hard halt at pre-registered threshold |
| Regime filter | Moderate [[12.2]](https://consensus.app/papers/cai-zhang-an-empirical-analysis-of-a-multistrategy/w:fddc26ce-39ad-4e82-8a3c-ad0fde7f8ec6/) | Ensemble/selection over single rule [[12.1]](https://consensus.app/papers/cai-zhang-an-empirical-analysis-of-a-multistrategy/w:fddc26ce-39ad-4e82-8a3c-ad0fde7f8ec6/) |
| Liquidation buffer | Mechanically required [[5.6]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/) | Model margin calls, not just PnL |

**Figure 2:** Risk control options and their evidence strength

## Validation Protocol and Go/No-Go Gates

Cost realism is non-negotiable: fee-only and zero-cost backtests materially inflate performance relative to fully costed runs with funding and slippage [[1.4]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/), and naive sign-based strategies fail once 10bp costs are imposed, with a cost-aware execution filter restoring profitability by cutting turnover [[13.1]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/) [[13.2]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/). Repeated optimization on data labeled out-of-sample, or omission of an OOS phase entirely, is a common and often unreported failure [[14.1]](https://consensus.app/papers/mroziewicz-ślepaczuk-a-novel-approach-to-trading-strategy-parameter/w:94da67ac-bdfb-4a98-aba5-c99c1fa15c1e/) [[14.2]](https://consensus.app/papers/mroziewicz-ślepaczuk-a-novel-approach-to-trading-strategy-parameter/w:94da67ac-bdfb-4a98-aba5-c99c1fa15c1e/). Walk-forward window length itself materially changes results, and single-time OOS testing on unseen data is the reliable check [[14.3]](https://consensus.app/papers/mroziewicz-ślepaczuk-a-novel-approach-to-trading-strategy-parameter/w:94da67ac-bdfb-4a98-aba5-c99c1fa15c1e/) [[14.4]](https://consensus.app/papers/mroziewicz-ślepaczuk-a-novel-approach-to-trading-strategy-parameter/w:94da67ac-bdfb-4a98-aba5-c99c1fa15c1e/). Two-stage screening does not guarantee higher returns but more often surfaces lower-drawdown alternatives under identical strict semantics [[1.5]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/).

Prospective paper trading is the decisive gate: a three-stage protocol moving from backtest to exchange-based paper trading to live trading quantifies the backtest-to-realization gap and identifies where performance deteriorates [[15.1]](https://consensus.app/papers/yu-zhou-can-ai-make-money-in-crypto-measuring-the-gap-from/w:4f035839-cfa8-4ac6-b4c0-684eb74b4921/) [[15.2]](https://consensus.app/papers/yu-zhou-can-ai-make-money-in-crypto-measuring-the-gap-from/w:4f035839-cfa8-4ac6-b4c0-684eb74b4921/). No general AI architecture has been shown to deliver persistent, cross-regime, capacity-aware net alpha in the public record [[2.2]](https://consensus.app/papers/zhu-cai-artificial-intelligence-in-equity-and-crypto/w:b259e677-8b5d-436c-b887-bd1d1ee871e1/), and technical capability is not evidence of profitability [[2.3]](https://consensus.app/papers/zhu-cai-artificial-intelligence-in-equity-and-crypto/w:b259e677-8b5d-436c-b887-bd1d1ee871e1/).

## Concrete Requirements for the Two Paper Strategies

For the **spot-long + perp-short funding carry** strategy, require: point-in-time funding series aligned to the bar clock as a step function [[1.3]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/); explicit accounting of both price convergence and funding payment as separate PnL legs [[5]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/); conservative constant funding fallback where realized funding is missing [[1.6]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/); and a capacity/liquidity screen, since the analogous cross-sectional alpha is concentrated in illiquid names [[8.2]](https://consensus.app/papers/huang-fan-from-hypotheses-to-factors-constrained-llm-agents/w:14a04245-b66e-4b32-a072-c3a374fd4a88/). Note the strategy's edge is a documented deviation from no-arbitrage that diminishes over time [[5.2]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/), so decay monitoring is mandatory.

For the **spot signal** strategy, require: a constrained, point-in-time signal DSL that forbids forward-looking features [[8.3]](https://consensus.app/papers/huang-fan-from-hypotheses-to-factors-constrained-llm-agents/w:14a04245-b66e-4b32-a072-c3a374fd4a88/); an append-only experiment trace recording hypothesis, recipe, metrics, and next-round decision [[8.4]](https://consensus.app/papers/huang-fan-from-hypotheses-to-factors-constrained-llm-agents/w:14a04245-b66e-4b32-a072-c3a374fd4a88/); multiple-testing adjustment (SPA or equivalent) before any rule is promoted [[7.2]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/) [[6.4]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/); and a decision gate that suppresses trades when attribution does not support them, which cut activity ~60% while maintaining or improving performance [[16.1]](https://consensus.app/papers/bhoir-rösner-explainabilitydriven-decision-gating-for/w:471804d2-7d71-4fa3-a341-66df65bd6bb1/) [[16.2]](https://consensus.app/papers/bhoir-rösner-explainabilitydriven-decision-gating-for/w:471804d2-7d71-4fa3-a341-66df65bd6bb1/).

**Go/no-go gates:** (1) net-of-cost Sharpe > 1.0 across ≥3 walk-forward folds with fees, slippage, and funding all charged [[13.3]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/); (2) survival of SPA/White's Reality Check at 5% [[7.2]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/) [[14.5]](https://consensus.app/papers/mroziewicz-ślepaczuk-a-novel-approach-to-trading-strategy-parameter/w:94da67ac-bdfb-4a98-aba5-c99c1fa15c1e/); (3) positive prospective paper-trading result over ≥3 months before any capital discussion [[15.1]](https://consensus.app/papers/yu-zhou-can-ai-make-money-in-crypto-measuring-the-gap-from/w:4f035839-cfa8-4ac6-b4c0-684eb74b4921/); (4) drawdown and turnover within pre-registered bounds [[1.5]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/). Report Sharpe, Sortino, Calmar, max drawdown, turnover, breakeven cost, and capacity alongside every result [[6.5]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/) [[6.6]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/).

**Limitations.** Most crypto-specific evidence comes from single-venue, large-cap samples with survivorship and contract-lifecycle biases explicitly unaddressed [[1.7]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/) [[1.8]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/); market impact and capacity are excluded from most simulations [[1.9]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/); several headline results are arXiv preprints rather than peer-reviewed, and the survey literature notes crypto's asset behavior is still poorly understood [[4.2]](https://consensus.app/papers/fang-ventre-cryptocurrency-trading-a-comprehensive-survey/w:c9cb7109-248f-4b9a-8a25-06209c16d08d/). Black-swan event windows are not isolated as dedicated stress tests [[1.10]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/). Treat all reported return figures as in-sample artifacts of their authors' protocols, not as expectations for this agent.
 
_These search results were found and analyzed using Consensus, an AI-powered search engine for research. Try it at https://consensus.app. © 2026 Consensus NLP, Inc. Personal, non-commercial use only; redistribution requires copyright holders’ consent._
 
## References
 
`1.` Deng K. AutoQuant: An auditable expert-system framework for execution-constrained auto-tuning in cryptocurrency perpetual futures. *Expert Systems with Applications.* 2026;333:133924-133924. doi:10.1016/j.eswa.2026.133924
 
> [1.1] In high-friction markets, attractive results may therefore reflect hidden implementation choices as much as signal quality. (Abstract)
 
> [1.2] We demonstrated, with BTC/USDT as an audited anchor case study and with replications on ETH/USDT, SOL/USDT, and AVAX/USDT, that common backtesting practices which neglect realistic costs or are prone to look-ahead bias can lead to a material overestimation of strategy performance. (Conclusion)
 
> [1.3] Crucially, our dataset includes a synchronized time series of funding rates extracted at 8-hour intervals, which we align to the 4-hour time axis as a step function (carried forward between funding timestamps under a carry-forward alignment). (Methods)
 
> [1.4] Empirically, fee-only and zero-cost backtests materially inflate apparent performance relative to fully costed runs with funding and slippage. (Abstract)
 
> [1.5] Two-stage screening does not guarantee higher returns; in the BTC anchor case and several replications, it more often surfaces lower-drawdown or less extreme alternatives under identical strict semantics. (Abstract)
 
> [1.6] Where realized funding is unavailable for a portion of the historical sample, we fall back to a conservative constant funding-rate assumption from the same trading-cost profile. (Methods)
 
> [1.7] Contract lifecycle and survivorship: We restrict attention to large, continuously traded perpetuals on major venues in our reproducible snapshot. (Discussion)
 
> [1.8] We do not systematically study delistings, symbol migrations, or exchange-specific contract re-specifications, which can introduce survivorship and data-availability biases in broader cross-sectional studies; we therefore do not claim portability of the reported parameterizations to newly listed, discontinued, or thinly traded contracts. (Discussion)
 
> [1.9] The experiments use small-account simulations under linear costs and exclude market impact and institutional capacity constraints. (Abstract)
 
> [1.10] While the long-horizon diagnostics span multiple market regimes, we do not separately isolate black-swan event windows (e.g., LUNA/FTX-style episodes) as dedicated stress tests in the main text and leave such event-conditioned analyses to future work. (Discussion)
 
`2.` Zhu L, Cai M. Artificial Intelligence in Equity and Crypto Markets: Progress, Profitability Evidence, and the Limits of Automated Investing. *arXiv.* 2026;abs/2609.04917. doi:10.48550/arxiv.2609.04917
 
> [2.1] Temporal contamination, repeated selection, survivorship, weak benchmarks, implementation costs, venue mechanics, and capacity can break translation to net alpha. (Abstract)
 
> [2.2] Within the public evidence examined here, no general AI architecture is shown to deliver persistent, cross-regime, capacity-aware net alpha. (Abstract)
 
> [2.3] Technical capability, however, is not evidence of investment profitability. (Abstract)
 
`3.` Bui D, Nguyen T. Systematic Trend-Following with Adaptive Portfolio Construction: Enhancing Risk-Adjusted Alpha in Cryptocurrency Markets. *arXiv.* 2026;abs/2602.11708. doi:10.48550/arxiv.2602.11708
 
> [3.1] [12] established that time-series momentum generates significant abnormal returns across asset classes. (Introduction)
 
> [3.2] Baltas and Kosowski [1] extended this to multiasset portfolios with volatility-scaled positions. (Introduction)
 
> [3.3] [8] documented that trend-following profits persist across two centuries of data, suggesting structural rather than anomalous origins. (Introduction)
 
> [3.4] Cryptocurrency markets exhibit pronounced momentum effects and regime-dependent volatility, presenting both opportunities and challenges for systematic trading strategies. (Abstract)
 
> [3.5] Trailing stops, in particular, have been analyzed by Kaminski and Lo [7], who showed that trendfollowing with adaptive exits significantly improves downside protection. (Introduction)
 
> [3.6] Our framework introduces three key innovations: (1) a dynamic trailing stop mechanism calibrated to intra-day volatility regimes, (2) a rolling Sharpe-ratio-based asset selection procedure with market-capitalization-aware filtering, and (3) a theoretically motivated asymmetric 70/30 long-short allocation scheme grounded in the empirical positive drift of crypto markets. (Abstract)
 
> [3.7] Through extensive out-of-sample backtesting across 150+ cryptocurrency pairs over a 36-month evaluation window (2022-2024), AdaptiveTrend achieves an annualized Sharpe ratio of 2.41, a maximum drawdown of -12.7%, and a Calmar ratio of 3.18, significantly outperforming benchmark trend-following strategies (TSMOM, time-series momentum) and equal-weighted buy-and-hold portfolios. (Abstract)
 
`4.` Fang F, Ventre C, Basios M, et al. Cryptocurrency Trading: A Comprehensive Survey. *Springer eBooks.* 2025;8:55-127. doi:10.1007/978-981-96-6839-7_4
 
> [4.1] The results showed that cross-sectional statistical arbitrage trading may be possible for cryptoassets subject to efficient executions and shorting. (Body)
 
> [4.2] Although they have some commonalities with more traditional assets, they have their own separate nature and their behaviour as an asset is still in the process of being understood. (Abstract)
 
`5.` He S, Manela A, Ross O, Von Wachter V. Fundamentals of Perpetual Futures. *SSRN Electronic Journal.* 2022. doi:10.2139/ssrn.4301150
 
> [5.1] Unlike fixed-maturity futures, perpetuals are not guaranteed to converge to the spot price. (Abstract)
 
> [5.2] Empirically, deviations from these prices in crypto are larger than in traditional currency markets, comove across currencies, and diminish over time. (Abstract)
 
> [5.3] Our paper provides a general explanation for their findings as perpetual futures are more expensive relative to the theoretical no-arbitrage price for most of the recent sample period across major cryptocurrencies. (Introduction)
 
> [5.4] Therefore, longing the spot and shorting the futures would be consistent with arbitrage trading directions. (Introduction)
 
> [5.5] These results indicate there are significant limits to arbitrage as in Gromb and Vayanos (2018) for cryptocurrencies in the early years. (Introduction)
 
> [5.6] We derive no-arbitrage prices for perpetual futures in frictionless markets and bounds in markets with trading costs. (Abstract)
 
`6.` Hudson RS, Urquhart A. Technical trading and cryptocurrencies. *Annals of Operations Research.* 2019;297:191-220. doi:10.1007/s10479-019-03357-1
 
> [6.1] Finally, we implement four popular adjustments of multiple hypothesis testing to safeguard against data-snooping bias and find that a large proportion of rules are still statistically significant, ranging from 20.35% of total rules to a high of 50.41%. (Results)
 
> [6.2] Finally, we show that technical trading rules cannot generate positive returns in the out-of-sample period for Bitcoin, but can for other cryptocurrencies. (Results)
 
> [6.3] Therefore our results demonstrate that technical trading rules have significant predictive power in cryptocurrency markets even after accounting for multiple hypothesis testing, but Bitcoin does not offer any predictability in the out-of-sample period. (Results)
 
> [6.4] Third, to safeguard against data-snooping we employ a number of multiple hypothesis tests. (Introduction)
 
> [6.5] The Sharpe, Sortino and Calmar ratios are also high, indicating the high risk-adjusted returns from implementing technical trading rules in the cryptocurrency sphere. (Results)
 
> [6.6] We also report the breakeven transaction costs which generally show a value that is higher than commonly seen in cryptocurrencies indicating that the profits generated from technical trading are not wiped out by the inclusion of transaction costs. (Results)
 
`7.` Wu Z, Pinsky E. On the Performance of Lagged Momentum and Reversal Strategies Across Daytime and Overnight Sessions in Bitcoin and Ethereum Cryptocurrencies. *Journal of risk and financial management.* 2026;19:692-692. doi:10.3390/jrfm19090692
 
> [7.1] The selected rules generate higher realized terminal wealth and more favorable drawdown and Sharpe-ratio outcomes than buy-and-hold along the observed full-sample path. (Abstract)
 
> [7.2] These realized differences, however, are not statistically significant in paired bootstrap tests, and Hansen’s Superior Predictive Ability test does not reject the null after accounting for the search over 300 cutoff–strategy combinations. (Abstract)
 
> [7.3] A chronological holdout exercise, in which selection uses only 2016–2020 and evaluation uses 2021–2025, further shows that the ETH rule persists, but the BTC training-selected rule underperforms buy-and-hold. (Abstract)
 
`8.` Huang Y, Fan Z, Hu K, Ye Y. From Hypotheses to Factors: Constrained LLM Agents in Cryptocurrency Markets. *arXiv.* 2026. doi:10.48550/arxiv.2604.26747
 
> [8.1] A ridgecombined equal-weight long-short portfolio trained only in sample achieves a 44.55% annualized return and Sharpe ratio of 1.55 in pure out-of-sample testing after a 5 basis point oneway trading cost. (Introduction)
 
> [8.2] The market-cap-weighted version performs poorly, indicating that the alpha is concentrated in smaller tokens and is capacity constrained. (Introduction)
 
> [8.3] The DSL supports crosssectional ranks, time-series transforms, nonlinear transforms, and linear combinations, but prevents arbitrary code generation and forward-looking features. (Introduction)
 
> [8.4] Each experiment trace records the hypothesis, rationale, recipe, empirical metrics, interpretation, and next-round decision. (Introduction)
 
`9.` Su J, Luo Y, Feng Y, Li T, Xu J. SwingGuard: Risk-Conditioned Multi-Agent Swing Trading with Dual-Timescale Governance. *arXiv.* 2026. doi:10.48550/arxiv.2610.12988
 
> [9.1] At the governance timescale, a five-minute Risk Controller performs conditional diagnosis, maintains persistent risk states with staged recovery, audits the proposal, and constrains execution until the next strategy revision. (Abstract)
 
> [9.2] The exposure-capped joint portfolio achieves a Sharpe ratio of 2.98, compared with 2.79 for an otherwise identical Post-hoc Risk variant. (Abstract)
 
`10.` Kurban A, Luo W, Zuo L, et al. WebCryptoAgent: Agentic Crypto Trading with Web Informatics. *arXiv.* 2026;abs/2601.04687. doi:10.48550/arxiv.2601.04687
 
> [10.1] We further introduce a decoupled control architecture that separates strategic hourly reasoning from a real-time second-level risk model, enabling fast shock detection and protective intervention independent of the trading loop. (Abstract)
 
> [10.2] Extensive experiments on real-world cryptocurrency markets demonstrate that WEBCRYPTOAGENT improves trading stability, reduces spurious activity, and enhances tailrisk handling compared to existing baselines. (Abstract)
 
`11.` Li N, Laryea A, Ihlamur Y. Optimal Stop-Loss and Take-Profit Parameterization for Autonomous Trading Agent Swarm. *arXiv.* 2026;abs/2604.27150. doi:10.48550/arxiv.2604.27150
 
> [11.1] Exit logic is often the least justified component of autonomous trading systems. (Introduction)
 
> [11.2] The study finds that exit design matters meaningfully: stronger configurations improve risk-adjusted performance and generally favor tighter loss limits, earlier profit capture, and closer trailing protection. (Abstract)
 
`12.` Cai J, Zhang D. An Empirical Analysis of a Multi-Strategy Integration Framework for Cryptocurrency Trading. *IEEE International Conference on Pattern Recognition and Machine Learning (PRML).* 2026. doi:10.1109/prml71097.2026.11687300
 
> [12.1] Fixed single strategies show substantial instability across windows and symbols. (Abstract)
 
> [12.2] Selection-based adaptation improves robustness under regime changes, and ensemble aggregation tends to yield the most reliable risk-adjusted behavior in most slices we examine. (Abstract)
 
`13.` Bysik A, Ślepaczuk R. Machine Learning-Based Bitcoin Trading Under Transaction Costs: Evidence From Walk-Forward Forecasting. *SSRN Electronic Journal.* 2026;abs/2606.00060. doi:10.2139/ssrn.6795938
 
> [13.1] All three models produce positive gross trading performance in selected configurations, but naive sign-based strategies fail once transaction costs of ten basis points are imposed. (Abstract)
 
> [13.2] A cost-aware execution filter, which permits trades only when the forecast magnitude exceeds a transaction-cost-based threshold, sharply reduces turnover and restores profitability in selected configurations. (Abstract)
 
> [13.3] The strongest long-only XGBoost strategy produces annualised returns above 65% with a Sharpe ratio above one. (Abstract)
 
`14.` Mroziewicz T, Ślepaczuk R. A novel approach to trading strategy parameter optimization using double out-of-sample data and walk-forward techniques. *arXiv.* 2026. doi:10.48550/arxiv.2602.10785
 
> [14.1] Additionally, a common but often unreported issue involves repeated optimizations on data designated as outof-sample, or the complete omission of an out-of-sample evaluation phase. (Introduction)
 
> [14.2] Additionally, a common but often unreported issue involves repeated optimizations on data designated as outof-sample or the complete omission of an out-of-sample evaluation phase. (Conclusion)
 
> [14.3] We demonstrate that the performance of a trading strategy using the Exponential Moving Average (EMA) evaluated within a walk-forward procedure based on the Robust Sharpe Ratio is highly dependent on the chosen window size. (Abstract)
 
> [14.4] The two best-performing parameter sets from the training data were applied to a 21-month out-of-sample testing period to ensure data independence. (Abstract)
 
> [14.5] Anghel (2021) applied White's Reality Check to technical and machine learning strategies, finding rare significant returns after data snooping and frictions; machine learning underperformed technical analysis due to higher transactions, with no added benefits over traditional markets. (Body)
 
`15.` Yu X, Zhou J, Ding G, et al. Can AI Make Money in Crypto? Measuring the Gap from Backtests to Real Markets. *arXiv.* 2026;abs/2609.34510. doi:10.48550/arxiv.2609.34510
 
> [15.1] We present a unified benchmark that evaluates representative machine learning, reinforcement learning, LLM-based, and agent-based trading methods in cryptocurrency markets through three progressively more realistic stages: historical backtesting, prospective exchange-based paper trading, and real-money live trading. (Abstract)
 
> [15.2] This protocol enables us to quantify the backtest-to-realization gap, identify when performance begins to deteriorate, and compare how this gap differs across major classes of AI trading methods. (Abstract)
 
`16.` Bhoir MN, Rösner A, Ichtev A, Golcarenarenji G, Gegov AE. Explainability-Driven Decision Gating for Risk-Controlled Algorithmic Trading. *2026 International Conference Automatics, Robotics and Artificial Intelligence (ICARAI).* 2026. doi:10.1109/icarai70085.2026.11635201
 
> [16.1] The performance of the decision framework is tested, and the results showed that the decision gate reduces the unnecessary trades while improving the performance which demonstrates control over the black box behaviour of Deep Neural Network using Explainable Artificial Intelligence (XAI). (Abstract)
 
> [16.2] This research showed that explainability is used not only to interpret decisions but also to control risk.The results demonstrate that the proposed approach reduces trading activity by approximately 60% while maintaining or improving overall portfolio performance, leading to lower transaction costs and more stable equity behaviour. (Abstract)
