# Expert Research: Funding Forecasts, Volatility Regimes and Decision Quality — 2026-12-03

## Executive summary

The next research upgrade should be a forecast-and-decision layer, not a more aggressive entry signal. Recent peer-reviewed research finds out-of-sample predictability in perpetual funding rates and incremental information in funding measures for Bitcoin spot-volatility forecasts. Neither result proves that a forecast can be monetized on OKX after costs. The agent must validate forecast accuracy, regime stability and net economic value separately.

Scope remains OKX public market data and Paper Trading only. No private API, API keys, Demo orders, live orders, leverage or Production changes.

## Research evidence

### 1. Funding rates can be forecast, but predictability is time-varying

Emre Inan, “Predictability of funding rates,” International Review of Financial Analysis, Volume 119, November 2026, Article 105464, DOI 10.1016/j.irfa.2026.105464.

The paper evaluates one-step-ahead Double Autoregressive (DAR) forecasts for Bitcoin perpetual funding on Binance and Bybit. The reported DAR forecasts outperform a no-change benchmark in forecast error and directional accuracy. The author also finds that local forecast stability changes over time.

Implications:
- A no-change/persistence forecast must remain the baseline.
- DAR is a candidate model to test, not a model to assume is superior on OKX.
- Track rolling forecast error and directional accuracy; detect degradation and fall back to a baseline or NO TRADE.
- Do not convert statistical forecast improvement into a profit claim without cost-aware simulation.

Source: https://doi.org/10.1016/j.irfa.2026.105464
Publisher: https://www.sciencedirect.com/science/article/pii/S1057521926003911

### 2. Funding contains information about volatility

Da-Hea Kim, “Perpetual futures as predictors of Bitcoin volatility,” Journal of Empirical Finance, November 2026, Article 101779, DOI 10.1016/j.jempfin.2026.101779.

The study reports that perpetual-futures funding and realized-volatility measures improve forecasts of Bitcoin spot volatility in heterogeneous autoregressive (HAR) models, with larger reported gains at weekly and monthly horizons.

Implications:
- Funding should be used as a risk-state feature as well as a possible carry input.
- Add a volatility forecast and uncertainty band to Paper decisions.
- When forecast volatility rises, increase the adverse-basis stress and expected execution-cost assumptions; do not merely scale up funding exposure.
- This is Bitcoin evidence and must be re-tested on OKX instruments before generalization.

Source: https://doi.org/10.1016/j.jempfin.2026.101779
Publisher: https://www.sciencedirect.com/science/article/pii/S0927539826000939

### 3. Backtest validation itself can be overfit

Jaewook Kim, “Beyond Accuracy: A Validation Framework for Machine Learning in Cryptocurrency Trading,” SSRN working paper, April 2026.

The paper reports that some refitted PBO/CSCV implementations can fail to detect planted signals under particular designs and that PBO thresholds should not be treated as universal statistical significance cutoffs. It also reports that many strategy variants become negative after transaction costs in its study corpus.

Implications:
- Do not treat a single PBO threshold, Sharpe ratio or train/test split as proof.
- Keep a final untouched chronological holdout.
- Pre-register a small model/parameter set and count every attempted variant.
- Use nested walk-forward selection, purging/embargo where overlapping labels require it, and a separate prospective Paper period.
- Report the full distribution of results, not only the best configuration.

Source: https://doi.org/10.2139/ssrn.6508779
SSRN: https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6508779

### 4. Execution is worse than a static order-book snapshot suggests

“The good, the bad, and latency: exploratory trading on Bybit and Binance,” Quantitative Finance, 2025, DOI 10.1080/14697688.2025.2515933.

The live order-placement study reports that realized execution can diverge from the latest order-book snapshot because of exchange, trader and network latency. It finds adverse selection for taker orders and a trade-off for marketable limit orders between worse fill prices and failure to fill immediately.

Implications:
- A Paper fill at the displayed best bid/ask is optimistic.
- Add a configurable latency/adverse-selection penalty to simulated fills.
- For marketable limits, model both fill probability and conditional fill price; do not assume every intended order fills.
- Until OKX-specific measurements exist, use conservative stress assumptions and label them as assumptions, not calibrated facts.

Source: https://doi.org/10.1080/14697688.2025.2515933

### 5. Funding mechanics do not guarantee basis convergence

He, Wang and Zhang, “A Shared Template Without Shared Feedback: Funding Rates in Cryptocurrency Perpetual Futures,” 2026 working paper.

The model and Binance evidence suggest that capital constraints, directional liquidations, rate caps and timing can prevent the nominal funding rule from producing immediate basis convergence.

Implications:
- Keep funding PnL and basis PnL separate.
- Do not assume basis mean reversion at settlement.
- A positive funding forecast is insufficient if the adverse basis scenario overwhelms expected carry.

Source: https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6185958

## Proposed forecast architecture for the OKX Paper agent

### A. Forecast targets (separate models)

1. Next realized funding rate for the exact settlement timestamp.
2. Spot realized volatility over 1h, 24h and 7d horizons.
3. Spot–Swap basis change and adverse excursion over the intended holding horizon.
4. Executable spread/depth deterioration around settlement.
5. Probability that a simulated order fills within its allowed price and time constraints.

Do not combine these targets into a single opaque model score.

### B. Baselines before complexity

For funding:
- Last-value persistence (no-change).
- Rolling mean / exponentially weighted mean.
- DAR candidate only after sufficient chronological history is available.

For volatility:
- Rolling realized volatility.
- EWMA volatility.
- HAR-style model only after baseline comparisons.

For basis:
- Current basis persistence.
- Rolling basis mean and dispersion.
- Regime-conditional basis model only after sufficient point-in-time samples.

A complex model is retained only if it improves genuinely out-of-sample forecast quality and net Paper economics over simple baselines.

### C. Point-in-time data requirements

Every observation must retain:
- Exchange event timestamp and local collection timestamp.
- Instrument ID, contract metadata and settlement interval.
- fundingRate/fundingTime and nextFundingRate/nextFundingTime as distinct pairs.
- mark price, index price, Spot and Swap bid/ask, order-book depth.
- realized volatility features calculated only from data available at the decision timestamp.
- data freshness, missingness, API errors and any rejected observation reason.

No future data, revised labels or post-settlement values may leak into a historical decision record.

### D. Forecast evaluation

Forecast quality:
- MAE and RMSE for rate/volatility point forecasts.
- Directional accuracy and confusion matrix for funding direction.
- Calibration and Brier score for probabilistic event/fill forecasts.
- Performance by instrument, volatility regime and funding interval.
- Rolling degradation monitor versus persistence baseline.

Economic quality:
- Four-fill fees and slippage.
- Latency and adverse-selection stress.
- Funding cash flow at actual settlement.
- Spot PnL, Swap PnL and basis PnL separately.
- Worst adverse excursion and drawdown.
- Net PnL under base and stressed cost/basis scenarios.

A model can forecast accurately yet be untradeable after costs. Forecast and economic evaluation must remain separate.

## Proposed decision policy (research hypothesis, not yet activated)

Return WATCH / NO TRADE when:
- data is stale, incomplete or not aligned to the future settlement;
- the forecast does not beat the persistence baseline over a pre-registered recent OOS window;
- the forecast uncertainty is large relative to the expected funding cash flow;
- forecast volatility or adverse basis stress can overwhelm the estimated net carry;
- depth, spread or fill probability makes four-fill execution uneconomic;
- the strategy's net result is not robust to conservative cost assumptions.

A PAPER candidate may be recorded only when all data and risk gates pass. This is not a live-trading authorization.

## Implementation order

1. Add append-only point-in-time observations; do not change order logic.
2. Ingest historical realized funding and preserve forecast-vs-realized pairs.
3. Add persistence and rolling-mean funding baselines.
4. Add rolling/EWMA volatility features.
5. Add walk-forward forecast evaluation and regime breakdowns.
6. Add latency, fill-probability and adverse-selection stress to Paper execution.
7. Only then test DAR/HAR candidates against baselines.
8. Keep cash-and-carry and cross-sectional funding-relative-value strategies in separate Paper sleeves.

## Go/no-go

No strategy should be described as profitable based on these papers. They motivate testable hypotheses, not guaranteed returns. The current Funding agent has not demonstrated prospective OKX net profitability. The existing Spot strategy's negative backtests remain a no-promotion signal.

Continue read-only public-data research and Paper validation. Keep ordersEnabled=False.
