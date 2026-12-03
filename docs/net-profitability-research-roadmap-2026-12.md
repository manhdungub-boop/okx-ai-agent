# Research an evidence-based trading decision framework to improve an OKX crypto…

**Question:** New follow-up: focus on what can genuinely improve the probability of positive NET profitability for an OKX crypto research agent restricted to public/read-only data and paper trading (no live trading, no private endpoints). Research and synthesize peer-reviewed and high-quality empirical evidence on: (1) which crypto strategy families have the strongest replicated out-of-sample evidence after realistic costs—time-series/cross-sectional momentum, trend, volatility premia, funding carry, basis, mean reversion, market making—and which are fragile or mostly backtest artifacts; (2) how funding-rate carry should be forecast across settlement horizons, including persistence, term structure, basis, funding crowding, regime dependence, and how to estimate expected net carry conservatively; (3) execution realism: bid/ask, depth, market impact, latency, adverse selection, maker/taker assumptions, partial fills, fee tiers, slippage models and capacity; (4) portfolio construction across assets and sleeves: volatility targeting, risk parity, correlation clustering, concentration limits, tail dependence and drawdown control; (5) practical statistical standards for claiming an edge: realistic benchmark, net expectancy, Sharpe/Sortino/Calmar, confidence intervals, bootstrap/block bootstrap, Deflated Sharpe Ratio, Probability of Backtest Overfitting, multiple-testing correction, walk-forward and prospective paper sample size; (6) a prioritized improvement roadmap for this specific codebase's current state: Spot backtests/walk-forward are negative, Funding public scanner currently has zero candidates passing strict filters, paper ledger exists but is not yet wired to scanner/history. Recommend what to research/test next, what NOT to optimize, and measurable go/no-go thresholds. Clearly separate replicated evidence from tentative findings and heuristics. No current coin recommendations, no guaranteed returns, no instructions to increase leverage. Explicitly connect to previous research in this thread.

# **Net Profitability** Levers for a Read-Only OKX Paper Agent

# The evidence says the biggest gains come from **cost realism, trial accounting, and wiring the ledger** — not from new signals.

This extends the thread's earlier conclusions: the prior turns established that fee-only backtests inflate performance and that validation discipline dominates signal choice. The corpus here sharpens that into a concrete diagnosis of your three symptoms — negative spot backtests, an empty funding scanner, and an unwired ledger.

## Which Strategy Families Survive Costs

Funding carry and basis have the strongest theoretical and empirical footing, but the returns are assumption-sensitive rather than arbitrage profits [[1.1]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/) [[1.2]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/). The spot-long/perp-short direction is consistent with no-arbitrage because perpetuals trade rich to theoretical value across most of the recent sample [[2.1]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/) [[2.2]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/), and a data-driven version yields high Sharpe ratios even at high cost tiers [[2.3]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/) [[2.4]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/). Trend and momentum are the next tier, but fragile: technical rules showed significant in-sample predictability surviving multiple-hypothesis adjustment, yet **no out-of-sample predictability for Bitcoin** [[3.1]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/) [[3.2]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/). Session-based momentum/reversal rules beat buy-and-hold on the observed path but failed paired bootstrap and Hansen's SPA tests [[4.1]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/) [[4.2]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/), and the BTC rule selected in training underperformed in holdout [[4.3]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/). Mean reversion and intraday breakout rules show no significant edge after costs [[5.1]](https://consensus.app/papers/wijesinghe-do-simple-technical-trading-rules-survive/w:2f5f8465-6bde-441d-9545-acfede60c243/), and simple technical rules on equity indices underperform buy-and-hold on total return [[5.2]](https://consensus.app/papers/wijesinghe-do-simple-technical-trading-rules-survive/w:2f5f8465-6bde-441d-9545-acfede60c243/). Market making is the weakest case: the maker component dragged down aggregate results versus pure taker, reflecting adverse selection in simple limit-order strategies [[6.1]](https://consensus.app/papers/bieganowski-ślepaczuk-explainable-patterns-in-cryptocurrency/w:6abff35e-c0c8-4d85-b210-52bb2e4fadc3/) [[6.2]](https://consensus.app/papers/bieganowski-ślepaczuk-explainable-patterns-in-cryptocurrency/w:6abff35e-c0c8-4d85-b210-52bb2e4fadc3/).

| Family | Best evidence | Verdict for paper agent |
|---|---|---|
| Funding carry / basis | High Sharpe at high cost tiers [[2.4]](https://consensus.app/papers/he-manela-fundamentals-of-perpetual-futures/w:2263012f-b2bd-4b1a-8148-32855f54eb3e/) | **Priority** — but assumption-sensitive [[1.1]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/) |
| Trend / TSMOM | In-sample only for BTC [[3.2]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/) | Secondary; needs OOS proof |
| Session momentum | Fails SPA [[4.2]](https://consensus.app/papers/wu-pinsky-on-the-performance-of-lagged-momentum-and-reversal/w:e4eb1cc0-a51a-47fa-8653-a9335fcc6d0c/) | Do not promote |
| Mean reversion | DSR ≈ 0 [[5.1]](https://consensus.app/papers/wijesinghe-do-simple-technical-trading-rules-survive/w:2f5f8465-6bde-441d-9545-acfede60c243/) | Deprioritize |
| Market making | Maker drags aggregate [[6.1]](https://consensus.app/papers/bieganowski-ślepaczuk-explainable-patterns-in-cryptocurrency/w:6abff35e-c0c8-4d85-b210-52bb2e4fadc3/) | Deprioritize |

**Figure 1:** Strategy families ranked by out-of-sample cost-adjusted evidence

## Forecasting Net Carry Conservatively

Funding is a persistent collateral drain, not a one-off cost, and liquidation risk runs through leverage, mark timing, and executable depth in one chain [[7.1]](https://consensus.app/papers/pindza-mashele-delayed-marks-funding-memory-and-forecasting/w:27910573-5693-4117-a13c-3b403a944c29/) [[7.2]](https://consensus.app/papers/pindza-mashele-delayed-marks-funding-memory-and-forecasting/w:27910573-5693-4117-a13c-3b403a944c29/). The no-arbitrage price is the risk-neutral expectation of spot sampled at a random time reflecting anchoring intensity [[8.1]](https://consensus.app/papers/ackerer-hugonnier-perpetual-futures-pricing/w:94662b4a-f20a-4c68-93d9-dc01fb967a49/), so carry should be modeled as a decaying spread, not a constant. Leverage dominates liquidation hazard (hazard ratio 8.21) while volatility regime and funding magnitude also matter [[1.3]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/) [[1.4]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/), and counterparty events are more damaging than directional crashes [[1.4]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/). Delayed marks create catch-up loss: expected overshoot scales with σδ/2π and bad-debt probability with the latency-to-margin ratio [[7.3]](https://consensus.app/papers/pindza-mashele-delayed-marks-funding-memory-and-forecasting/w:27910573-5693-4117-a13c-3b403a944c29/). **Conservative estimate:** use a constant funding fallback where realized funding is missing, charge slippage proportional to size and volatility, and require the spread to exceed all costs before entry [[1.5]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/) [[1.6]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/).

## Execution Realism and Portfolio Construction

Crypto order books are relatively shallow with high liquidity costs versus established markets [[9.1]](https://consensus.app/papers/schnaubelt-rende-testing-stylized-facts-of-bitcoin-limit-order/w:9c4016f9-51f9-422e-9244-5f8516943e4f/), and zero-fee regimes widen spreads and shallow depth, raising total customer costs [[10.1]](https://consensus.app/papers/galati-exchange-market-share-market-makers-and-murky/w:b73a9a96-89ce-4359-9b81-2cf94de22439/) [[10.2]](https://consensus.app/papers/galati-exchange-market-share-market-makers-and-murky/w:b73a9a96-89ce-4359-9b81-2cf94de22439/). Forward-looking slippage metrics derived from current book microstructure predict cascade losses better than backward-looking VaR [[11.1]](https://consensus.app/papers/sepper-slippageatrisk-sar-a-forwardlooking-liquidity-risk/w:1cd51c4d-82ab-421e-b4ed-096610877838/) [[11.2]](https://consensus.app/papers/sepper-slippageatrisk-sar-a-forwardlooking-liquidity-risk/w:1cd51c4d-82ab-421e-b4ed-096610877838/). For portfolio construction, volatility scaling is the best-supported sizing rule [[12.1]](https://consensus.app/papers/bui-nguyen-systematic-trendfollowing-with-adaptive-portfolio/w:132ba872-0cde-4790-b1d1-227023eaa631/), and concentration caps plus CVaR objectives are the documented carry-portfolio controls [[1.7]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/). Tail dependence is real: taker and maker sleeves stay positively correlated in normal regimes because they share predictive features [[6.3]](https://consensus.app/papers/bieganowski-ślepaczuk-explainable-patterns-in-cryptocurrency/w:6abff35e-c0c8-4d85-b210-52bb2e4fadc3/).

## Statistical Standards and the Roadmap

Raw out-of-sample profit is not evidence — a random-weights null made +23% over nine years [[13.1]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/) [[13.2]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/). The Deflated Sharpe Ratio corrects for selection bias and non-normality [[14.1]](https://consensus.app/papers/bailey-prado-the-deflated-sharpe-ratio-correcting-for-selection/w:5e98f9b7-1323-4903-bcd8-bc2916abb0e5/), and PBO computed on design data alone predicted an agent's out-of-sample failure in advance [[13.3]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/) [[13.4]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/). A leaky oracle posting Sharpe 35 survived DSR and PBO testing, so statistical correction is not redundant with architectural look-ahead guards [[13.5]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/). Honest evaluation rejected every LLM-discovered strategy while certifying passive benchmarks [[13.6]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/), and the MinervaScore showed no significant forward relationship on unseen real data [[15.1]](https://consensus.app/papers/santoni-jouanne-equity-strategy-backtesting-luck-or-edge-the/w:8b00fdda-5ba9-403a-b242-3fb836a3dfff/). Cost-aware execution filters that trade only when forecast magnitude exceeds a cost threshold sharply reduce turnover and restore profitability [[16.1]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/), though the best cost-aware specs still did not significantly beat buy-and-hold after bootstrap [[16.2]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/).

**Roadmap, in priority order.** (1) Wire the paper ledger to scanner and history first — without it you cannot compute trial counts, and every deflation method depends on that ledger [[13.7]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/). (2) Re-run the funding scanner with a cost-aware threshold rather than loosening filters; zero candidates may be correct behavior [[16.1]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/). (3) Diagnose negative spot backtests as a cost/execution problem before touching parameters [[16.3]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/) [[17.1]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/). (4) Add DSR, PBO, and SPA gates to every promotion decision [[15.2]](https://consensus.app/papers/santoni-jouanne-equity-strategy-backtesting-luck-or-edge-the/w:8b00fdda-5ba9-403a-b242-3fb836a3dfff/). **Do not optimize:** signal parameters, lookback windows, or leverage. Two-stage screening does not guarantee higher returns and more often surfaces lower-drawdown alternatives [[17.2]](https://consensus.app/papers/deng-autoquant-an-auditable-expertsystem-framework-for/w:eda37667-8342-4be2-b348-7995cda5839b/), and walk-forward results depend heavily on window size [[3.3]](https://consensus.app/papers/hudson-urquhart-technical-trading-and-cryptocurrencies/w:c2379915-696e-46b3-ba6e-8669b97b8b1e/). **Go/no-go:** net Sharpe > 1.0 across ≥3 folds with full costs [[16.4]](https://consensus.app/papers/bysik-ślepaczuk-machine-learningbased-bitcoin-trading-under/w:aecd0379-9b9a-440e-8609-e81ec0e5ed4c/); DSR and PBO gates passed [[14.1]](https://consensus.app/papers/bailey-prado-the-deflated-sharpe-ratio-correcting-for-selection/w:5e98f9b7-1323-4903-bcd8-bc2916abb0e5/) [[13.3]](https://consensus.app/papers/gençay-what-survives-honest-evaluation-leakagesafe/w:8ae65f7d-9b56-469d-af09-fbfcb59f0c0e/); positive prospective paper result over ≥3 months; drawdown and turnover within pre-registered bounds. **Limitations:** several key results are preprints or single-venue studies, liquidation triggers are reduced-form [[1.8]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/), and reported returns are not achievable-profit estimates [[1.2]](https://consensus.app/papers/pindza-centralized–decentralized-exchange-funding-rate/w:ea546234-cb8f-4b7e-af79-d1f23d4e049f/).
 
_These search results were found and analyzed using Consensus, an AI-powered search engine for research. Try it at https://consensus.app. © 2026 Consensus NLP, Inc. Personal, non-commercial use only; redistribution requires copyright holders’ consent._
 
## References
 
`1.` Pindza E. Centralized–decentralized exchange funding rate arbitrage as a basis trade: risk decomposition, stress testing, and portfolio construction under venue uncertainty. *Digital Finance.* 2026;8:48. doi:10.1007/s42521-026-00213-3
 
> [1.1] The results show that net annualized returns are driven mainly by funding carry, but that these returns are highly assumption-sensitive and should not be interpreted as frictionless arbitrage profits. (Abstract)
 
> [1.2] The results support relative conclusions about risk channels, leverage discipline, stress vulnerability, and venue-aware allocation rather than a claim that the reported annualized returns are directly achievable in live markets. (Conclusion)
 
> [1.3] At the same time, leverage remains the dominant Cox predictor (hazard ratio 8.21 versus 8.07 under the synthetic input), so the central leverage-discipline conclusion does not depend on the synthetic-rate specification. (Results)
 
> [1.4] Funding and residual market risk account for the largest variance shares, leverage and volatility regime dominate liquidation hazard, and stress tests show that counterparty-risk episodes are more damaging than purely directional price crashes. (Abstract)
 
> [1.5] Slippage costs are modeled as proportional to position size and market volatility, with a baseline coefficient of 5 basis points per transaction. (Methods)
 
> [1.6] The strategy return for each funding period is computed as the funding spread multiplied by leverage, less slippage and amortized gas costs. (Methods)
 
> [1.7] The exercise aggregates dYdX's hourly funding rates to the eight-hour Binance decision interval and otherwise retains the same rolling-position design, standardized Cox covariates, 95% CVaR objective, and 60% concentration cap. (Methods)
 
> [1.8] The liquidation trigger is a reduced-form approximation of venue margin engines, and the cost assumptions necessarily simplify execution, gas, and liquidity conditions. (Conclusion)
 
`2.` He S, Manela A, Ross O, Von Wachter V. Fundamentals of Perpetual Futures. *SSRN Electronic Journal.* 2022. doi:10.2139/ssrn.4301150
 
> [2.1] Our paper provides a general explanation for their findings as perpetual futures are more expensive relative to the theoretical no-arbitrage price for most of the recent sample period across major cryptocurrencies. (Introduction)
 
> [2.2] Therefore, longing the spot and shorting the futures would be consistent with arbitrage trading directions. (Introduction)
 
> [2.3] An implied arbitrage strategy yields high Sharpe ratios. (Abstract)
 
> [2.4] Table 12 Performance of Unrestricted Trading Strategy Over Time: Data-driven Strategy, High Trading Costs Tier | | | 2020 | 2021 | 2022 | 2023 | 2024 | All | |------|------------|--------|--------|--------|--------|--------|--------| | BTC | SR | 2.34 | 2.69 | -0.02 | 1.30 | 6.39 | 2.00 | (Results)
 
`3.` Hudson RS, Urquhart A. Technical trading and cryptocurrencies. *Annals of Operations Research.* 2019;297:191-220. doi:10.1007/s10479-019-03357-1
 
> [3.1] To safeguard against data-snooping, we implement a number of multiple hypothesis procedures which confirms our findings that technical trading rules do offer significant predictive power and profitability to investors. (Abstract)
 
> [3.2] However there is no predictability for Bitcoin in the out-of-sample period, although predictability remains in other cryptocurrency markets. (Abstract)
 
> [3.3] However one of the issues when examining the out-of-sample performance of any investment strategy is the choice of the in-and out-ofsample periods. (Abstract)
 
`4.` Wu Z, Pinsky E. On the Performance of Lagged Momentum and Reversal Strategies Across Daytime and Overnight Sessions in Bitcoin and Ethereum Cryptocurrencies. *Journal of risk and financial management.* 2026;19:692-692. doi:10.3390/jrfm19090692
 
> [4.1] The selected rules generate higher realized terminal wealth and more favorable drawdown and Sharpe-ratio outcomes than buy-and-hold along the observed full-sample path. (Abstract)
 
> [4.2] These realized differences, however, are not statistically significant in paired bootstrap tests, and Hansen’s Superior Predictive Ability test does not reject the null after accounting for the search over 300 cutoff–strategy combinations. (Abstract)
 
> [4.3] A chronological holdout exercise, in which selection uses only 2016–2020 and evaluation uses 2021–2025, further shows that the ETH rule persists, but the BTC training-selected rule underperforms buy-and-hold. (Abstract)
 
`5.` Wijesinghe U. Do Simple Technical Trading Rules Survive Realistic Costs? Walk-Forward, Deflated-Sharpe and Monte-Carlo Evidence from 30 Years of Equity-Index Data. *SSRN Electronic Journal.* 2026. doi:10.2139/ssrn.6977700
 
> [5.1] Mean-reversion and intraday breakout rules show no significant edge (deflated Sharpe ratio ≈ 0). (Abstract)
 
> [5.2] On total return, every rule underperforms buy-and-hold. (Abstract)
 
`6.` Bieganowski B, Ślepaczuk R. Explainable Patterns in Cryptocurrency Microstructure. *arXiv.* 2026. doi:10.48550/arxiv.2602.00776
 
> [6.1] Consequently, although the equal-weighted combination reduces some volatility, the generally weaker performance of the maker component tends to drag down the aggregate results compared Figure 12: Equity curve for the averaged backtest. (Results)
 
> [6.2] This reinforces the finding that, for these specific predictive signals, the information advantage is most effectively monetized through immediate liquidity taking rather than passive provision, particularly given the adverse selection risks inherent in simple limit order strategies. (Results)
 
> [6.3] | IR** | 17.43 | 5.53 | 0.1 | -0.44 | 17.47 | -0.02 | 1.19 | 0.66 | 37.52 | -0.52 | during extreme events like the October 10th flash crash, they remain positively correlated during normal regimes as they rely on identical predictive features. (Results)
 
`7.` Pindza E, Mashele HP. Delayed Marks, Funding Memory, and Forecasting Liquidation-Tail Risk in Crypto Perpetual Futures. *Forecasting.* 2026;8:76-76. doi:10.3390/forecast8050076
 
> [7.1] This paper develops a first-passage density-forecasting framework in which the executable price is observed through a delayed or smoothed mark, funding is a persistent collateral drain, and liquidation occurs when isolated-margin surplus reaches its maintenance boundary. (Abstract)
 
> [7.2] Crypto perpetual futures embed liquidation risk in one chain: leverage and funding move the margin boundary, the mark determines when a crossing is observed, and executable depth determines the concession paid after detection. (Abstract)
 
> [7.3] Under a fixed delay, expected overshoot is σδ/2π, and bad-debt probability is a Gaussian tail governed by the latency-to-margin ratio σδ/m. (Abstract)
 
`8.` Ackerer D, Hugonnier JN, Jermann UJ. Perpetual Futures Pricing. *Mathematical Finance.* 2025;36:481-499. doi:10.1111/mafi.70018
 
> [8.1] In particular, we show that the futures price is given by the risk‐neutral expectation of the spot sampled at a random time that reflects the intensity of the price anchoring. (Abstract)
 
`9.` Schnaubelt M, Rende J, Krauß C. Testing Stylized Facts of Bitcoin Limit Order Books. *Journal of risk and financial management.* 2019;12:25-25. doi:10.3390/jrfm12010025
 
> [9.1] Also, we find limit order books to be relatively shallow and liquidity costs to be relatively high when compared to established markets. (Abstract)
 
`10.` Galati L. Exchange market share, market makers, and murky behavior: The impact of no-fee trading on cryptocurrency market quality. *Journal of Banking & Finance.* 2024;165:107222-107222. doi:10.1016/j.jbankfin.2024.107222
 
> [10.1] I find that although zero fees increase investors’ willingness to trade, thereby prima facie increasing liquidity, their elimination encourages market makers to widen the bid–ask spread and provide a shallower market depth, which in turn reduces liquidity. (Abstract)
 
> [10.2] Notably, despite the removal of trading fees, total transaction costs increased for customers. (Abstract)
 
`11.` Sepper O. Slippage-at-Risk (SaR): A Forward-Looking Liquidity Risk Framework for Perpetual Futures Exchanges. *arXiv.* 2026. doi:10.48550/arxiv.2603.09164
 
> [11.1] Unlike backward-looking metrics such as Value-at-Risk computed on historical returns or realized deficit distributions, SaR provides a \emph{forward-looking} assessment of liquidation execution risk derived from current order book microstructure. (Abstract)
 
> [11.2] Empirical analysis using Hyperliquid order book data, including the October 10, 2025 liquidation cascade, demonstrates SaR's predictive validity as a leading indicator of systemic stress. (Abstract)
 
`12.` Bui D, Nguyen T. Systematic Trend-Following with Adaptive Portfolio Construction: Enhancing Risk-Adjusted Alpha in Cryptocurrency Markets. *arXiv.* 2026;abs/2602.11708. doi:10.48550/arxiv.2602.11708
 
> [12.1] Baltas and Kosowski [1] extended this to multiasset portfolios with volatility-scaled positions. (Introduction)
 
`13.` Gençay E. What survives honest evaluation? Leakage-safe, search-aware assessment of LLM-driven trading strategy discovery. *arXiv.* 2026. doi:10.48550/arxiv.2608.27734
 
> [13.1] The random-weights null made +23% over the nine evaluation years. (Results)
 
> [13.2] 3. Rawout-of-sample profit is not evidence. (Results)
 
> [13.3] On this field the agent's best in-sample discovery ( +0 . 37 ) degraded out of sample ( -0 . 23 ); the search's PBO of 0 . (Results)
 
> [13.4] 80 , computed on design data alone, said before the evaluation window was opened that the in-sample winner would likely underperform. (Results)
 
> [13.5] First, the agent can only act through registry-validated tools whose feature space excludes look-ahead by construction; we show that this guardrail is not redundant with statistical correction: a deliberately leaky oracle posting a Sharpe ratio of 35 survives Deflated Sharpe and probability-of-backtest-overfitting testing completely. (Abstract)
 
> [13.6] Across a 453-stock point-in-time US equity universe and a 39-ETF multi-asset universe with realistic transaction, impact, and borrow costs, honest evaluation certifies passive benchmarks (out-of-sample confidence intervals excluding zero), rejects every LLM-discovered strategy (across two frontier models, search budgets up to one hundred candidates, and five repeated runs), catching selection luck, predicted rank degradation, and out-of-sample collapse through complementary instruments, and evaluates a human trader's production rule system under identical instruments. (Abstract)
 
> [13.7] Second, the system records every strategy evaluation its search performs and deflates all reported performance by that trial count, tracing how the best in-sample Sharpe ratio climbs with each trial while the deflation threshold, driven by the agent's own search, climbs faster. (Abstract)
 
`14.` Bailey DH, De Prado ML. The Deflated Sharpe Ratio: Correcting for Selection Bias, Backtest Overfitting, and Non-Normality. *The Journal of Portfolio Management.* 2014;40:94-107. doi:10.3905/jpm.2014.40.5.094
 
> [14.1] The Deflated Sharpe Ratio (DSR) corrects for two leading sources of performance inflation: Selection bias under multiple testing and non-Normally distributed returns. (Abstract)
 
`15.` Santoni ML, Jouanne V, Scullin ML. Equity Strategy Backtesting: Luck or Edge? The MinervaScore as a Statistical Robustness Grade. *arXiv.* 2026. doi:10.48550/arxiv.2608.23808
 
> [15.1] In a pre-registered test on unseen real-market data, the score showed no significant forward relationship in a population with limited surviving edge (Spearman rho_s = 0.013, one-sided permutation p = 0.40). (Abstract)
 
> [15.2] The score combines four established validation quantities: Deflated Sharpe Ratio, Probability of Backtest Overfitting, Superior Predictive Ability, and Minimum Track Record Length, with a regime-stability diagnostic. (Abstract)
 
`16.` Bysik A, Ślepaczuk R. Machine Learning-Based Bitcoin Trading Under Transaction Costs: Evidence From Walk-Forward Forecasting. *SSRN Electronic Journal.* 2026;abs/2606.00060. doi:10.2139/ssrn.6795938
 
> [16.1] A cost-aware execution filter, which permits trades only when the forecast magnitude exceeds a transaction-cost-based threshold, sharply reduces turnover and restores profitability in selected configurations. (Abstract)
 
> [16.2] Although cost-aware execution strongly improves the machine-learning strategy relative to the unfiltered baseline, the best cost-aware specifications do not significantly outperform buy-and-hold in Sharpe-ratio terms after bootstrap adjustment. (Conclusion)
 
> [16.3] The results show that the main obstacle in hourly cryptocurrency trading is not only weak predictability, but also the way forecasts are converted into trades. (Abstract)
 
> [16.4] The strongest long-only XGBoost strategy produces annualised returns above 65% with a Sharpe ratio above one. (Abstract)
 
`17.` Deng K. AutoQuant: An auditable expert-system framework for execution-constrained auto-tuning in cryptocurrency perpetual futures. *Expert Systems with Applications.* 2026;333:133924-133924. doi:10.1016/j.eswa.2026.133924
 
> [17.1] Empirically, fee-only and zero-cost backtests materially inflate apparent performance relative to fully costed runs with funding and slippage. (Abstract)
 
> [17.2] Two-stage screening does not guarantee higher returns; in the BTC anchor case and several replications, it more often surfaces lower-drawdown or less extreme alternatives under identical strict semantics. (Abstract)
