# Research an evidence-based trading decision framework to improve an OKX crypto…

**Question:** New follow-up: deepen the expert-trader decision process specifically for a crypto OKX agent that may only use public/read-only data and paper trading. Research and synthesize (with paper citations preserved) the evidence on (1) market-regime identification and regime-dependent strategy selection for crypto: trend/range, volatility state, liquidity state, risk-on/off, funding/basis regimes; compare simple transparent filters with HMM/ML regime classifiers and discuss overfitting; (2) combining independent signals without double-counting correlated evidence, including trend/momentum, funding carry, basis, order-book or spread/liquidity proxies, volatility and market breadth; (3) professional trade lifecycle: pre-trade checklist, entry threshold after all costs, sizing by volatility and portfolio risk, holding/exit rules, stop conditions, cooldowns, and no-trade decisions; (4) risk-of-ruin, fat tails, gap/slippage, liquidation and basis divergence risks for delta-neutral Spot-long/Perpetual-short funding carry; (5) monitoring and model governance: drift, live-vs-paper discrepancies, data-quality gates, kill switches, change control, and how to prevent parameter tuning on the test set. Deliver an implementable decision policy with explicit gates and pseudocode-level logic, but distinguish empirically supported findings from expert heuristics. Do not provide current buy/sell signals or claim guaranteed profitability. Use peer-reviewed research, prioritizing crypto studies from 2019-2026 and foundational papers where relevant. Explicitly connect findings to the prior research in this thread.

# **Regime-Aware Decision Policy** for a Read-Only OKX Paper Agent

# Regime filters, signal de-correlation, and governance gates are the three levers with real evidence; most parameter tuning is not.

This follow-up extends the prior framework's cost-realism and validation gates with crypto-specific regime evidence, signal-combination evidence, and carry-tail evidence. The honest summary: regime classifiers show strong in-sample fit but thin out-of-sample proof, signal combination helps mainly when sleeves are kept separate, and the carry trade's dominant risk is leverage and venue failure rather than direction.

## Regime Identification: Transparent Filters vs. HMM/ML Classifiers

Crypto returns are non-stationary with abrupt regime shifts, which makes linear models like ARIMA structurally inappropriate [[1.1]](https://consensus.app/papers/balamurugan-madgoziyev-cryptocurrency-trend-detection-using-hidden-markov/w:426b4247-acbf-4d3b-9954-99a307a3bf83/) [[2.1]](https://consensus.app/papers/malekinezhad-rafati-markov-and-hidden-markov-models-for-regime/w:22c37501-b348-41cb-9d85-9ab10b578d28/). Hidden Markov models address this by modeling structural breaks as regime switches and emitting posterior state probabilities usable for decisions [[1.2]](https://consensus.app/papers/balamurugan-madgoziyev-cryptocurrency-trend-detection-using-hidden-markov/w:426b4247-acbf-4d3b-9954-99a307a3bf83/) [[2.2]](https://consensus.app/papers/malekinezhad-rafati-markov-and-hidden-markov-models-for-regime/w:22c37501-b348-41cb-9d85-9ab10b578d28/). A four-state Gaussian HMM on five major cryptocurrencies identified bull, bear, sideways, and high-volatility states, with bull most persistent (0.924) and high-volatility most transient (0.624) [[1.3]](https://consensus.app/papers/balamurugan-madgoziyev-cryptocurrency-trend-detection-using-hidden-markov/w:426b4247-acbf-4d3b-9954-99a307a3bf83/) [[1.4]](https://consensus.app/papers/balamurugan-madgoziyev-cryptocurrency-trend-detection-using-hidden-markov/w:426b4247-acbf-4d3b-9954-99a307a3bf83/), and reported 84.8% state accuracy and 78.4% directional accuracy on a held-out window [[1.5]](https://consensus.app/papers/balamurugan-madgoziyev-cryptocurrency-trend-detection-using-hidden-markov/w:426b4247-acbf-4d3b-9954-99a307a3bf83/). Bayesian non-homogeneous HMMs with four states gave the best one-step-ahead forecasts for BTC, ETH, and XRP [[3.1]](https://consensus.app/papers/koki-leonardos-exploring-the-predictability-of-cryptocurrencies/w:537f04c8-34b4-4f74-8cef-a7185ed63650/) [[3.2]](https://consensus.app/papers/koki-leonardos-exploring-the-predictability-of-cryptocurrencies/w:537f04c8-34b4-4f74-8cef-a7185ed63650/), and a parsimonious diagonal-covariance HMM outperformed a full-covariance specification for Bitcoin [[4.1]](https://consensus.app/papers/giudici-hashish-a-hidden-markov-model-to-detect-regime-changes-in/w:1bea73de-a052-4dbf-af8a-b32a15d771f2/). Hybrid K-means plus HMM improved log-likelihood and BIC over standalone models, with bull and bear regimes highly persistent and sideways acting as a transitional buffer [[5.1]](https://consensus.app/papers/haryani-market-regime-detection-in-bitcoin-time-series/w:fa3a1f5f-860b-47d1-ac4a-3ca043e911f8/) [[5.2]](https://consensus.app/papers/haryani-market-regime-detection-in-bitcoin-time-series/w:fa3a1f5f-860b-47d1-ac4a-3ca043e911f8/).

The overfitting caveat is serious. No predictor systematically predicts crypto returns across all states, and frequent regime alternation warrants caution in using forecasts for decisions [[3.3]](https://consensus.app/papers/koki-leonardos-exploring-the-predictability-of-cryptocurrencies/w:537f04c8-34b4-4f74-8cef-a7185ed63650/). Fixed single strategies show substantial instability across windows and symbols, while selection-based adaptation and ensemble aggregation improve risk-adjusted reliability [[6.1]](https://consensus.app/papers/du-deep-learning-enhanced-multiday-turnover/w:039b315d-5fe1-42f2-9019-613a12fbbdcb/) [[6.2]](https://consensus.app/papers/du-deep-learning-enhanced-multiday-turnover/w:039b315d-5fe1-42f2-9019-613a12fbbdcb/). A momentum-gated architecture that strips decaying assets and enforces minimax correlation survived a 20-year walk-forward including 2008 [[7.1]](https://consensus.app/papers/chakraborty-singh-taming-the-black-swan-a-momentumgated-hierarchical/w:5b847798-0764-4cef-ad63-96ae2e1fd091/) [[7.2]](https://consensus.app/papers/chakraborty-singh-taming-the-black-swan-a-momentumgated-hierarchical/w:5b847798-0764-4cef-ad63-96ae2e1fd091/), but this is a single long simulation, not independent replication. **Recommendation:** use a transparent volatility-state and trend filter as the primary gate, and treat HMM state probabilities as a secondary, capped-weight input only after out-of-sample confirmation.

## Combining Signals Without Double-Counting

The strongest combination evidence favors **separate sleeves over composite scores**. Combining value and momentum into one ranking produced higher annualized return (3.01% vs 2.73%) but a worse Sharpe (0.157 vs 0.168), higher volatility (7.71% vs 5.51%), and a deeper drawdown (−26.61% vs −17.48%) than keeping independent sleeves [[8.1]](https://consensus.app/papers/morales-dont-mix-what-should-be-separated-why-combining/w:1434fa60-8a8b-4565-a9c6-fc741f4a937a/) [[8.2]](https://consensus.app/papers/morales-dont-mix-what-should-be-separated-why-combining/w:1434fa60-8a8b-4565-a9c6-fc741f4a937a/); the separate-sleeves edge was 52bp annualized at matched risk, attributed to preserving the −0.349 correlation between streams [[8.3]](https://consensus.app/papers/morales-dont-mix-what-should-be-separated-why-combining/w:1434fa60-8a8b-4565-a9c6-fc741f4a937a/) [[8.4]](https://consensus.app/papers/morales-dont-mix-what-should-be-separated-why-combining/w:1434fa60-8a8b-4565-a9c6-fc741f4a937a/). Trend-following systems are strongly correlated with each other, so their analytical results can be used for performance attribution rather than treated as independent alpha [[9.1]](https://consensus.app/papers/sepp-lucic-the-science-and-practice-of-trendfollowing-systems/w:678e408f-ac46-444b-96b1-58006d6044e7/). Trend-following alpha is excess spectral mass at low frequencies, and longer lookbacks additionally benefit from squared drift [[9.2]](https://consensus.app/papers/sepp-lucic-the-science-and-practice-of-trendfollowing-systems/w:678e408f-ac46-444b-96b1-58006d6044e7/) [[9.3]](https://consensus.app/papers/sepp-lucic-the-science-and-practice-of-trendfollowing-systems/w:678e408f-ac46-444b-96b1-58006d6044e7/), meaning momentum and carry are not interchangeable evidence. A parsimonious three-matrix formulation using only prices, volumes, and market caps beat the market on two non-overlapping out-of-sample sets at Sharpe 1.06 and 1.32 versus 0.78 and 1.14, net of 5bp [[10.1]](https://consensus.app/papers/halperin-are-three-matrices-all-you-need-to-beat-the-market/w:ca435615-8cab-4c43-9a04-1105cebe6e0d/), and a no-trade band cut turnover from 2.4 to 0.9 while raising Sharpe from 0.13 to 0.34 [[10]](https://consensus.app/papers/halperin-are-three-matrices-all-you-need-to-beat-the-market/w:ca435615-8cab-4c43-9a04-1105cebe6e0d/) [[10.2]](https://consensus.app/papers/halperin-are-three-matrices-all-you-need-to-beat-the-market/w:ca435615-8cab-4c43-9a04-1105cebe6e0d/).

Hysteresis rebalancing. Cumulative net return of the monthly momentum long-short traded every month with no band (grey, turnover 2 . 4, Sharpe 0 . 13) and with a no-trade band (red, turnover 0 . 9, Sharpe 0 . 34), the band trading only when a challenger beats a held name by more than a tolerance. The dotted line marks the end of the validation period. [[10]](https://consensus.app/papers/halperin-are-three-matrices-all-you-need-to-beat-the-market/w:ca435615-8cab-4c43-9a04-1105cebe6e0d/)

*How to read: Two cumulative net-return lines over time: grey is monthly rebalancing with no band, red trades only when a challenger beats a held name by more than a tolerance. The dotted vertical line marks the end of the validation period; a higher, smoother line is better.*
**Figure 1:** Turnover reduction from hysteresis no-trade band

**Policy:** require each signal family (trend, carry, basis, liquidity/spread, volatility, breadth) to enter as its own sleeve with its own risk budget; cap pairwise correlation of sleeve returns; never sum correlated z-scores into one composite.

## Trade Lifecycle and Carry-Specific Tail Risk

Exit logic is the least-justified component of autonomous systems, and calibration favors tighter loss limits, earlier profit capture, and closer trailing protection [[11.1]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/) [[11.2]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/), though that study's own search was effectively in-sample with no deflated-Sharpe correction [[11.3]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/). Volatility-scaled sizing is the best-supported sizing rule, with momentum profits largely attributable to volatility scaling and scaled portfolios reducing tail risk and drawdowns [[12.1]](https://consensus.app/papers/zhang-a-lowfrequency-quantitative-trading-strategy-based/w:52dbde8d-2c7b-40a4-8d40-3ae59429b18c/) [[12.2]](https://consensus.app/papers/zhang-a-lowfrequency-quantitative-trading-strategy-based/w:52dbde8d-2c7b-40a4-8d40-3ae59429b18c/); ATR-based stops and target-volatility sizing limit losses in extreme conditions [[12.3]](https://consensus.app/papers/zhang-a-lowfrequency-quantitative-trading-strategy-based/w:52dbde8d-2c7b-40a4-8d40-3ae59429b18c/) [[12.4]](https://consensus.app/papers/zhang-a-lowfrequency-quantitative-trading-strategy-based/w:52dbde8d-2c7b-40a4-8d40-3ae59429b18c/). For the delta-neutral carry, the trade is best understood as a **basis trade**, not low-risk arbitrage: it fails through funding-spread compression, imperfect hedging, execution frictions, forced liquidation, and settlement disruption [[13.1]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/) [[13.2]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/). Leverage and volatility regime dominate liquidation hazard, and counterparty events are more damaging than directional crashes [[13.3]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/) [[13.4]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/). Perpetuals are not guaranteed to converge to spot [[14.1]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/), deviations comove across currencies and diminish over time [[14.2]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/), and the no-arbitrage price is the risk-neutral expectation of spot sampled at a random time reflecting anchoring intensity [[15.1]](https://consensus.app/papers/ackerer-hugonnier-perpetual-futures-pricing/w:94662b4a-f20a-4c68-93d9-dc01fb967a49/). Only 40% of top cross-venue opportunities survive costs and spread reversals, with forced exits in 95% of opportunities [[16.1]](https://consensus.app/papers/zhivkov-the-twotiered-structure-of-cryptocurrency-funding/w:6bc4f3c3-d153-4991-9086-dab4308b78e7/) [[16.2]](https://consensus.app/papers/zhivkov-the-twotiered-structure-of-cryptocurrency-funding/w:6bc4f3c3-d153-4991-9086-dab4308b78e7/). Required collateral rises monotonically under volatility stress and is lowest for BTC, highest for long-tail assets [[17.1]](https://consensus.app/papers/krestenko-butov-dynamic-collateral-control-for-permissionless-spot/w:a93563dd-737d-4727-962b-602d0cf67f36/) [[17.2]](https://consensus.app/papers/krestenko-butov-dynamic-collateral-control-for-permissionless-spot/w:a93563dd-737d-4727-962b-602d0cf67f36/).



## Implementable Policy, Gates, and Governance

The lifecycle below is the decision spine; every stage is a gate, and failure at any gate means **no trade**, which is a valid output.

**Paper-trading decision lifecycle**

```mermaid
flowchart LR; A[Data quality gate] --> B{Regime filter pass}; B -->|no| Z[No trade]; B -->|yes| C[Signal sleeves scored]; C --> D{Net edge after costs}; D -->|no| Z; D -->|yes| E[Vol-scaled sizing]; E --> F{Portfolio risk cap}; F -->|no| Z; F -->|yes| G[Enter with stops]; G --> H[Monitor drift and basis]; H --> I{Kill switch}; I -->|yes| Z; I -->|no| J[Exit or roll]
```
**Figure 3:** Gated paper-trading decision lifecycle for the OKX agent

**Pseudocode-level gates.** (1) *Data gate:* require fresh funding, mark, index, and book snapshots; reject on gaps. (2) *Regime gate:* permit carry only when funding is positive and persistent; permit trend only when the volatility state is not the transient high-vol state [[1.4]](https://consensus.app/papers/balamurugan-madgoziyev-cryptocurrency-trend-detection-using-hidden-markov/w:426b4247-acbf-4d3b-9954-99a307a3bf83/). (3) *Cost gate:* enter only when forecast magnitude exceeds a transaction-cost-based threshold, which sharply reduces turnover and restores profitability [[5.1]](https://consensus.app/papers/haryani-market-regime-detection-in-bitcoin-time-series/w:fa3a1f5f-860b-47d1-ac4a-3ca043e911f8/). (4) *Sizing gate:* scale to realized volatility [[12.1]](https://consensus.app/papers/zhang-a-lowfrequency-quantitative-trading-strategy-based/w:52dbde8d-2c7b-40a4-8d40-3ae59429b18c/), cap leverage well below venue maximums since leverage dominates liquidation hazard [[13.3]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/), and raise collateral under volatility stress [[17.1]](https://consensus.app/papers/krestenko-butov-dynamic-collateral-control-for-permissionless-spot/w:a93563dd-737d-4727-962b-602d0cf67f36/). (5) *Exit gate:* tighter stops, earlier profit capture, stale-close rules [[11.4]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/). (6) *Cooldown:* after a stop, block re-entry for a fixed window to prevent churn.

**Governance.** Prevent test-set tuning by freezing hyperparameters at earlier-study values and refitting only walk-forward [[10.3]](https://consensus.app/papers/halperin-are-three-matrices-all-you-need-to-beat-the-market/w:ca435615-8cab-4c43-9a04-1105cebe6e0d/); use non-overlapping out-of-sample windows [[10.1]](https://consensus.app/papers/halperin-are-three-matrices-all-you-need-to-beat-the-market/w:ca435615-8cab-4c43-9a04-1105cebe6e0d/); apply multiple-testing correction before promotion [[11.5]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/); and treat randomized splits as robustness sampling, not clean future simulation [[11.6]](https://consensus.app/papers/li-laryea-optimal-stoploss-and-takeprofit-parameterization/w:3c3d4691-dbee-4727-a04a-f1de1460ca83/). Report Sharpe, Sortino, Calmar, max drawdown, turnover, breakeven cost, and capacity [[12.5]](https://consensus.app/papers/zhang-a-lowfrequency-quantitative-trading-strategy-based/w:52dbde8d-2c7b-40a4-8d40-3ae59429b18c/). **Go/no-go:** net Sharpe > 1.0 across ≥3 walk-forward folds with full costs; survival of a multiple-testing test; positive prospective paper result over ≥3 months; drawdown and turnover within pre-registered bounds. **Limitations:** several regime and carry results are preprints or single-venue studies; liquidation triggers are reduced-form approximations [[13.5]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/); and reported returns are assumption-sensitive, not achievable-profit estimates [[13.6]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/).
 
_These search results were found and analyzed using Consensus, an AI-powered search engine for research. Try it at https://consensus.app. © 2026 Consensus NLP, Inc. Personal, non-commercial use only; redistribution requires copyright holders’ consent._
 
## References
 
`1.` Balamurugan P, Madgoziyev G, Sabitkhanovich AA, W A, Rahman F. Cryptocurrency Trend Detection Using Hidden Markov Models in Digital Asset Analysis Systems. *2026 1st International Conference on Sustainable Solutions in Engineering Technologies and Earth Science (ICSSETES).* 2026. doi:10.1109/icssetes69816.2026.11764159
 
> [1.1] Cryptocurrency markets are non-stationary with sudden shifts of regimes between market states with different structures (sustained uptrends, long-term downtrends, consolidation, and periods of high volatility periods), which makes linear time series models (ARIMA, exponential smoothing) inappropriate for trend detection as they assume stationarity which is systematically violated by the data. (Abstract)
 
> [1.2] Hidden Markov Models (HMM) offer a principled probabilistic approach to regime identification without requiring stationarity, a natural way to model structural breaks as regime switches, and give rise to posterior state probability distributions at every observation, which can be used for making decisions. (Abstract)
 
> [1.3] The four hidden states are identified as S1 (Bull: mean daily return + 1.84%, volatility 2.48%), S2 (Bear: -1.48%, 3.84%), S3 (Sideways: -0.08%, 1.24%), and S4 (High-Volatility: +0.24%, 6.84%). (Abstract)
 
> [1.4] The state transition matrix reveals that the Bull state has the highest self-persistence probability (0.924), the Bear state shows intermediate persistence (0.848), and the High-Volatility state is the most transient (self-persistence 0.624), consistent with the empirical observation that volatility spikes are short-lived but high-consequence events in cryptocurrency markets. (Abstract)
 
> [1.5] The HMM achieves state prediction accuracy of 84.8% on the heldout test set (July-December 2024; 183 days per asset; $\mathrm{n}={9 1 5}$ pooled observations) and an AIC of 1,248-substantially below ARIMA $(1,684)$ and the naïve baseline (2,048)-while generating trading signals with 78.4% directional accuracy and a mean annualised Sharpe ratio of 1.84 on the test period, compared with 1.24 for ARIMA-signal strategies and 0.84 for buy-and-hold. (Abstract)
 
`2.` Malekinezhad H, Rafati R. Markov and Hidden Markov Models for Regime Detection in Cryptocurrency Markets: Evidence from Bitcoin (2024–2026). *Preprints.org.* 2026. doi:10.20944/preprints202603.0831.v1
 
> [2.1] Cryptocurrency markets are characterized by high volatility, structural breaks, and non-stationary behavior, which often limit the effectiveness of traditional linear time-series models. (Abstract)
 
> [2.2] Hidden Markov Models provide a probabilistic framework capable of identifying unobservable market states that generate observed price dynamics. (Abstract)
 
`3.` Koki C, Leonardos S, Piliouras G. Exploring the predictability of cryptocurrencies via Bayesian hidden Markov models. *Research in International Business and Finance.* 2021;59:101554-101554. doi:10.1016/j.ribaf.2021.101554
 
> [3.1] Our results indicate that the Non-Homogeneous Hidden Markov (NHHM) model with four states has the best one-step-ahead forecasting performance among all competing models for all three series. (Abstract)
 
> [3.2] Our empirical findings demonstrate that multi-state Non-Homogeneous Hidden Markov models offer improved forecasts on all considered cryptocurrency return series. (Conclusion)
 
> [3.3] Moreover, along with the absence of predictors that systematically predict cryptocurrency returns in all possible states, the frequent alternations suggest that interested parties ought to be cautious when using forecasts to inform their decisions. (Conclusion)
 
`4.` Giudici P, Hashish IA. A hidden Markov model to detect regime changes in cryptoasset markets. *Quality and Reliability Engineering International.* 2020;36:2057-2065. doi:10.1002/qre.2673
 
> [4.1] In particular, a parsimonious model with a diagonal covariance matrix leads to better predictions, compared with a model with a full covariance matrix. (Abstract)
 
`5.` Haryani CA. Market Regime Detection in Bitcoin Time Series Using K-Means Clustering and Hidden Markov Models. *Journal of Digital Market and Digital Currency..* 2026;3:75-95. doi:10.47738/jdmdc.v3i1.57
 
> [5.1] The results reveal that the hybrid K Means and Hidden Markov Model approach achieves superior performance compared to a standalone model, as indicated by a higher log likelihood and a lower Bayesian Information Criterion value. (Abstract)
 
> [5.2] The transition probability matrix shows that bullish and bearish regimes are highly persistent, while the sideways regime acts as a transitional buffer that connects both market extremes. (Abstract)
 
`6.` Du Y. Deep Learning Enhanced Multi-Day Turnover Quantitative Trading Algorithm for Chinese A-Share Market. *arXiv.* 2025;abs/2506.06356. doi:10.48550/arxiv.2506.06356
 
> [6.1] These results represent substantial outperformance relative to both market benchmarks and alternative systematic strategies while maintaining characteristics suitable for institutional implementation. (Abstract)
 
> [6.2] The key innovations of our approach include the integration of cross-sectional prediction with opening signal distribution analysis, the development of adaptive position sizing algorithms incorporating real-time liquidity constraints, the implementation of comprehensive grid-search optimization for dynamic risk management, and the creation of multigranularity market timing models that operate across multiple time horizons. (Abstract)
 
`7.` Chakraborty A, Singh R. Taming the Black Swan: A Momentum-Gated Hierarchical Optimisation Framework for Asymmetric Alpha Generation. *arXiv.* 2026;abs/2604.09060. doi:10.48550/arxiv.2604.09060
 
> [7.1] The framework's momentum filter systematically stripped away decaying assets, while the minimax immunisation layer and powered by a hyperresponsive 3-month SLSQP covariance optimiser, acted as an automated circuit breaker against explosive semi-variance. (Conclusion)
 
> [7.2] Empirical validation via a comprehensive 20-year walk-forward backtest (2006-2025), which covers significant stress events like the 2008 Global Financial Crisis, confirms that the framework produces substantial excess alpha relative to the standard S&P 500 benchmark. (Abstract)
 
`8.` Morales C. Don't Mix What Should Be Separated: Why Combining Value and Momentum Signals Destroys Alpha. *SSRN Electronic Journal.* 2026. doi:10.2139/ssrn.6255159
 
> [8.1] While the combined ranking method produces a higher annualized return (3.01% versus 2.73%), the separate sleeves approach achieves a higher Sharpe ratio (0.168 versus 0.157) with substantially lower volatility (5.51% versus 7.71%) and a markedly shallower maximum drawdown (−17.48% versus −26.61%). (Abstract)
 
> [8.2] Using the Top 1,000 U.S. equities over the period 2000–2026, with long/short dollar-neutral portfolios, monthly rebalancing, and 100 positions per side, the study finds that the separate sleeves approach delivers superior risk-adjusted performance. (Abstract)
 
> [8.3] A volatility-matched comparison confirms that the separate sleeves methodology outperforms by 52 basis points annualized when both strategies are equalized at the same risk level. (Abstract)
 
> [8.4] These results are attributable to the separate sleeves framework's preservation of the negative correlation between value and momentum return streams (−0.349), which functions as an organic diversification mechanism that is structurally diluted under the combined ranking approach. (Abstract)
 
`9.` Sepp A, Lucic VM. The Science and Practice of Trend-Following Systems. *arXiv.* 2026. doi:10.48550/arxiv.2607.19497
 
> [9.1] Empirically, we evaluate the systems on liquid contracts, and show that all TF systems are strongly correlated and our analytical results can be applied for their performance attribution. (Abstract)
 
> [9.2] In the frequency domain, the expected return is represented as a Poisson-kernel reading of the analytical or empirical spectrum of the volatility-normalized returns: the system profits at zero drift when the kernel-weighted spectral mass exceeds one, so trend-following alpha is excess spectral mass at low frequencies. (Abstract)
 
> [9.3] Longer lookbacks benefit in addition from the squared drift of the return process. (Abstract)
 
`10.` Halperin I. Are Three Matrices All You Need To Beat the Market? Observable Matrix Dynamics for Portfolio Optimization. *arXiv.* 2026. doi:10.48550/arxiv.2607.27461
 
> [10.1] A portfolio built on the forecasts, a market-neutral momentum long-short blended with an opportunistic long-only sleeve, beats the market on two non-overlapping out-of-sample test sets, January 2022 to December 2024 and January 2025 to July 2026, at Sharpes of $1.06$ and $1.32$ against the market's $0.78$ and $1.14$, respectively, net of a five-basis-point trading cost and marked to market daily. (Abstract)
 
> [10.2] We present a simple framework for dynamic portfolio management that uses nothing but daily prices, trading volumes, and market capitalizations. (Abstract)
 
> [10.3] Section 4 constructs the portfolio, calibrates it, and reports its results in sample over 2018-2021 and out of sample over 2022-2024, and Section 5 carries the analysis to a clean, non-overlapping test set spanning January 2025 to July 2026. (Introduction)
 
`11.` Li N, Laryea A, Ihlamur Y. Optimal Stop-Loss and Take-Profit Parameterization for Autonomous Trading Agent Swarm. *arXiv.* 2026;abs/2604.27150. doi:10.48550/arxiv.2604.27150
 
> [11.1] Exit logic is often the least justified component of autonomous trading systems. (Introduction)
 
> [11.2] The study finds that exit design matters meaningfully: stronger configurations improve risk-adjusted performance and generally favor tighter loss limits, earlier profit capture, and closer trailing protection. (Abstract)
 
> [11.3] The search is still effectively in-sample for practical purposes, the number of trades remains limited relative to the size of the grid, and no deflated-Sharpe correction is applied despite the relevance of selection-bias concerns [3]. (Discussion)
 
> [11.4] The qualitative lesson is stable even if the precise parameter values are not: tighter downside control, faster profit capture, and disciplined stale-close rules matter more than wide, loosely justified defaults. (Conclusion)
 
> [11.5] The next step should be prospective validation with walkforward testing, explicit correction for multiple testing [5], and a volatility-segmentation analysis built on sub-samples large enough to support reliable inference. (Conclusion)
 
> [11.6] The randomized split is therefore better viewed as a robustness-oriented sampling choice than as a clean simulation of future performance. (Discussion)
 
`12.` Zhang S. A Low-Frequency Quantitative Trading Strategy Based on Trend Filtering and Momentum Signals: Empirical Evidence from A-Share Banking Stocks. *International Conference on Digital Economy and Information Technology.* 2025. doi:10.1145/3788763.3788797
 
> [12.1] Moskowitz, Ooi, and Pedersen demonstrate that a large portion of momentum profits comes from volatility scaling, in which position sizes are adjusted according to recent return volatility [6]. (Body)
 
> [12.2] Volatility-scaled momentum portfolios significantly outperform their unscaled counterparts by reducing tail risk and drawdowns, especially during high-volatility market regimes [6,7]. (Body)
 
> [12.3] This study develops a low-frequency quantitative trading strategy that integrates long-term trend filtering (MA120), momentum breakout signals (EMA12–EMA30), and RSI pullback confirmation, combined with ATR-based stop-loss and a target-volatility position sizing mechanism. (Abstract)
 
> [12.4] The findings indicate that trend filtering effectively reduces noise in sideways markets, the momentum–RSI combination captures medium-term trend opportunities, and ATR-based risk control substantially limits losses during extreme market conditions. (Abstract)
 
> [12.5] Performance evaluation follows standard industry and academic metrics: we report annualized return, annualized volatility, Sharpe ratio, win rate, maximum drawdown, and turnover, and compare the proposed strategy against simple EMA-cross baselines and fixedposition benchmarks consistent with the literature [6,11]. (Body)
 
`13.` Pindza E. Centralized–decentralized exchange funding rate arbitrage as a basis trade: risk decomposition, stress testing, and portfolio construction under venue uncertainty. *Digital Finance.* 2026;8:48. doi:10.1007/s42521-026-00213-3
 
> [13.1] Funding rate arbitrage between centralized and decentralized cryptocurrency exchanges is often described as a low-risk carry strategy, but this description is incomplete because the trade can fail through funding-spread compression, imperfect cross-venue hedging, execution frictions, forced liquidation, and settlement or smart-contract disruption. (Abstract)
 
> [13.2] The answer is that it is best understood as a basis trade whose apparent stability depends on funding-spread persistence, hedge quality, liquidity, margin resilience, and venue reliability. (Conclusion)
 
> [13.3] Funding and residual market risk account for the largest variance shares, leverage and volatility regime dominate liquidation hazard, and stress tests show that counterparty-risk episodes are more damaging than purely directional price crashes. (Abstract)
 
> [13.4] The results show that net annualized returns are driven mainly by funding carry, but that these returns are highly assumption-sensitive and should not be interpreted as frictionless arbitrage profits. (Abstract)
 
> [13.5] The liquidation trigger is a reduced-form approximation of venue margin engines, and the cost assumptions necessarily simplify execution, gas, and liquidity conditions. (Conclusion)
 
> [13.6] The results support relative conclusions about risk channels, leverage discipline, stress vulnerability, and venue-aware allocation rather than a claim that the reported annualized returns are directly achievable in live markets. (Conclusion)
 
`14.` He S, Manela A, Ross O, Von Wachter V. Fundamentals of Perpetual Futures. *SSRN Electronic Journal.* 2022. doi:10.2139/ssrn.4301150
 
> [14.1] Unlike fixed-maturity futures, perpetuals are not guaranteed to converge to the spot price. (Abstract)
 
> [14.2] Empirically, deviations from these prices in crypto are larger than in traditional currency markets, comove across currencies, and diminish over time. (Abstract)
 
`15.` Ackerer D, Hugonnier JN, Jermann UJ. Perpetual Futures Pricing. *Mathematical Finance.* 2025;36:481-499. doi:10.1111/mafi.70018
 
> [15.1] In particular, we show that the futures price is given by the risk‐neutral expectation of the spot sampled at a random time that reflects the intensity of the price anchoring. (Abstract)
 
`16.` Zhivkov P. The Two-Tiered Structure of Cryptocurrency Funding Rate Markets. *Mathematics.* 2026;14:346-346. doi:10.3390/math14020346
 
> [16.1] While 17% of observations exhibit economically significant arbitrage spreads (≥20 basis points), only 40% of top opportunities generate positive returns after transaction costs and spread reversals. (Abstract)
 
> [16.2] Delta-neutral portfolio simulations reveal that successful arbitrage requires both high spreads and sufficient duration before inevitable reversals, with forced exits occurring in 95% of opportunities. (Abstract)
 
`17.` Krestenko A, Butov M, Berezovskiy R, Bolotin D. Dynamic Collateral Control for Permissionless Spot Perpetual Basis Trading. *arXiv.* 2026. doi:10.48550/arxiv.2605.05089
 
> [17.1] In comparative calibration, the required collateral rises monotonically under volatility stress. (Abstract)
 
> [17.2] The collateral is the lowest for BTC and increases significantly for long tail assets such as LINK and DOGE. (Abstract)
