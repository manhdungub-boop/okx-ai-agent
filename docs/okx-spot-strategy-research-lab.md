# OKX Spot Strategy Research Lab

## Purpose
Systematically study a small, predeclared set of transparent Spot strategies. The lab is an evaluation harness, not a profit generator or autonomous order executor. It uses public OKX market data only.

## Fixed candidate families
1. **Baseline EMA/RSI/MACD:** existing EMA(20/50), RSI(14), MACD(12/26/9) trend/momentum rule.
2. **Trend pullback:** EMA20 above EMA50, price reclaims EMA20 after a pullback, RSI in a middle band, and positive MACD histogram.
3. **Donchian breakout:** close breaks the previous 20-candle high while above EMA50; exit on a 10-candle low break or EMA20 deterioration.
4. **Bollinger mean reversion:** close below the 20-candle lower band with RSI below 30, only while price remains above EMA50; exit toward the 20-candle mean.
5. **MACD regime cross:** positive MACD histogram cross while price and EMA20 are above EMA50; exit on negative cross or loss of EMA50.

All rules use completed 1H candles and are evaluated at candle close, with simulated fills at the next candle open. Signals never place orders. These are hypotheses to test, not recommendations or evidence of a persistent edge.

## Evaluation protocol
- Instruments: BTC-USDT, ETH-USDT, SOL-USDT on OKX Spot.
- History: at least 2,220 completed 1H candles per instrument.
- Warm-up: 60 candles before each evaluation window.
- Out-of-sample windows: three chronological 720-candle windows; no shuffling.
- Costs: base 0.10% fee + 0.05% slippage per side; stressed 0.15% fee + 0.15% slippage per side. These are explicit test assumptions, not a claim about the user's actual OKX fee tier or realized market impact.
- Comparator: buy-and-hold with identical starting balance, allocation, fee and slippage assumptions. It is a return comparator, not a risk-matched benchmark.
- Report: return, realized/unrealized PnL, closed trades, win rate, profit factor, expectancy, max drawdown, excess return versus buy-and-hold, and each chronological window.

## Promotion gate (research only)
A candidate must have at least 30 closed trades, positive net expectancy, profit factor >= 1.20, max drawdown <= 5%, positive returns in all three out-of-sample windows, outperform the matched buy-and-hold comparator in at least two windows, and remain positive-expectancy / PF >= 1.20 under stressed costs. Failure of any check leaves it `RESEARCH_ONLY`. Passing all checks only qualifies it for further Paper observation; it does not enable Demo or Live trading.

## Anti-overfitting controls
- Candidate definitions and thresholds are fixed before the evaluation run.
- No parameter search, repeated threshold tuning, or selecting a single lucky window.
- Use chronological out-of-sample periods and stressed costs.
- Keep all tried candidate definitions and reports so that repeated research does not hide failed experiments.
- Treat low trade counts as insufficient evidence, not as success.
- Re-evaluate on later unseen data; a candidate can be rejected after performance decay.

The Probability of Backtest Overfitting research explains why selecting the best in-sample strategy among many alternatives can produce false confidence. A 2024 comparison of out-of-sample validation methods discusses purged combinatorial cross-validation and the limitations of ordinary walk-forward evaluation. A 2026 crypto microstructure study found that some features contain predictive information but machine-learning models overfit and realistic fees eliminated the tested strategy edge. This supports starting with a compact, transparent candidate set rather than an unconstrained ML search.

## Future ML stage
Do not train a high-capacity model until there is a durable, timestamped dataset of completed candles, signals, execution assumptions, and forward outcomes. Any future model must use purged/embargoed chronological validation, a fixed untouched final test period, and a benchmark comparison. Model output may rank research hypotheses only; it must never directly control an exchange order.

## References
- OKX API documentation, public market data and candlesticks: https://www.okx.com/docs-v5/en/
- Bailey et al. (2017), *The Probability of Backtest Overfitting*: https://doi.org/10.21314/jcf.2016.322
- Arian et al. (2024), *Backtest overfitting in the machine learning era*: https://doi.org/10.1016/j.knosys.2024.112477
- Pindza (2026), *Microstructure alpha: hierarchical learning and cross-asset transfer in cryptocurrency markets*: https://doi.org/10.3389/fbloc.2026.1811716
- Hudson & Urquhart (2019), *Technical trading and cryptocurrencies*: https://doi.org/10.1007/s10479-019-03357-1

## Safety
Public OKX Spot data only. No API key, account balance, order placement, withdrawal, transfer, margin, futures, leverage, or production deployment. `PAPER_ALLOW_BUYS=false` remains the default. No automatic strategy promotion or real-money permission is implemented.
