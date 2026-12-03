# Expert Research: Execution Costs, Funding Carry and Basis Risk — 2026-12-03

## Executive conclusion

A quoted funding rate or basis spread is not a tradeable profit forecast. The strategy must estimate the cash flow that can actually be captured after four fills, executable bid/ask prices, slippage/market impact, funding uncertainty, basis movement, and forced-exit risk. If the expected edge does not comfortably exceed these costs under conservative assumptions, the correct action is NO TRADE.

This note is research guidance for the existing read-only, Paper-only OKX project. It does not authorize live trading, Demo orders, leverage, private API access, or production deployment.

## Evidence reviewed

1. **Alexander, Chen, Deng and Wang (2024), Journal of Financial Markets, “Arbitrage opportunities and efficiency tests in crypto derivatives.”** The study tests crypto derivative arbitrage under conservative transaction-cost scenarios and explicitly models slippage for larger orders when top-of-book liquidity is insufficient. Its reported BTC/ETH differences also caution against assuming one asset's execution economics generalize to another. This is options/perpetual cross-market research, not a direct validation of our Spot-long/Swap-short strategy.
   - DOI: https://doi.org/10.1016/j.finmar.2024.100930
   - https://www.sciencedirect.com/science/article/pii/S138641812400048X

2. **Zhivkov (2026), Mathematics, “The Two-Tiered Structure of Cryptocurrency Funding Rate Markets.”** The paper uses 35.7 million one-minute observations across 26 venues and 749 symbols over eight days. It reports that only 40% of top funding-spread opportunities generated positive returns after transaction costs and spread reversals in its cross-venue simulations; forced exits were common in that setup. The short eight-day sample and cross-venue design mean these figures are warnings, not parameters to copy into OKX.
   - DOI: https://doi.org/10.3390/math14020346
   - https://www.mdpi.com/2227-7390/14/2/346

3. **He, Wang and Zhang (2026 working paper), “A Shared Template Without Shared Feedback: Funding Rates in Cryptocurrency Perpetual Futures.”** Their Binance sample and model indicate that funding rules do not guarantee immediate basis convergence; capital constraints, liquidation and directional basis reversals can weaken the stabilizing mechanism. This is a working paper, not proof of a universal market law.
   - https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6185958

4. **Ruan and Streltsov (2024 working paper), “Perpetual Contracts and Market Quality: Evidence from Cryptocurrencies.”** Their evidence associates funding windows with wider spot spreads and information-risk effects. This supports measuring both legs around each instrument's actual settlement time rather than assuming constant liquidity.
   - https://qihongruan.github.io/papers/perpetuals-compressed.pdf

5. **Gornall, Rinaldi and Xiao (2025 revision), “Perpetual Futures and Basis Risk: Evidence from Cryptocurrency.”** Their work emphasizes that speculative demand and constrained arbitrage capital can sustain deviations between perpetuals and underlying assets. Basis risk must therefore be measured as a position risk, not treated as a guaranteed convergence profit.
   - https://papers.ssrn.com/sol3/papers.cfm?abstract_id=5036933

## Implications for our OKX Paper agent

### 1. Separate four different quantities

- **Quoted funding:** the current or next-cycle rate shown by the exchange.
- **Expected realized funding:** a forecast for the rate actually applied at the matching future settlement timestamp.
- **Executable entry/exit cost:** fees plus price impact on each of the four fills (Spot open/close and Swap open/close), using order-book depth rather than only best bid/ask.
- **Residual basis PnL:** mark-to-executable change in the Spot–Swap relationship, measured separately from funding cash flow.

Do not combine these into one opaque “net funding” number. Preserve each component in the observation record and Paper ledger.

### 2. Use a conservative event-level net PnL model

For a matched Spot-long / linear USDT Swap-short pair:

Net PnL = realized funding cash flow + Spot price PnL + Swap price PnL - Spot fees - Swap fees - entry/exit slippage - residual basis loss.

The scanner's current estimatedNetBps is a screening approximation. It currently uses top-of-book spreads and configured fee/slippage assumptions; it is not a full depth-aware execution simulation. Label it as an estimate and do not interpret it as expected realized profit.

### 3. Capture the funding event window

For each instrument, use its actual exchange settlement timestamp. Capture public snapshots at configurable offsets before and after settlement (initial research design: -120m, -60m, -15m, -5m, settlement, +5m, +15m, +60m, +120m). Record:
- Spot and Swap bid/ask, spread and available depth at fixed quote-notional bands
- mark price, index price, executable mid and mark/index basis
- current funding rate, next funding rate, and their paired timestamps
- 24h quote volume, data freshness, and any missing/stale fields

These offsets are a measurement plan, not an assertion that all markets share the same liquidity cycle. Evaluate OKX-specific patterns before adding a no-trade window.

### 4. Normalize rates without confusing economics

Retain the actual per-event funding rate and settlement interval. For cross-instrument ranking, additionally calculate a clearly labelled normalized rate (e.g. 8-hour equivalent) only when the interval is known and the conversion assumption is documented. Never replace event-level expected cash flow with annualized or normalized figures; intervals and forecast uncertainty differ.

### 5. Add a conservative decision gate

A candidate should remain WATCH / NO TRADE unless all are true:
- both legs are live, matched, liquid and have fresh public data;
- the funding rate is paired with a future settlement timestamp;
- executable depth is sufficient for the tested Paper notional on both legs;
- conservative net PnL remains positive after four-fill costs and an adverse basis shock;
- the estimated edge remains positive under a stressed slippage/fee scenario;
- no stale book, abnormal spread, missing contract metadata, or settlement ambiguity exists.

The adverse basis shock and stress-cost multipliers must be pre-registered and selected from measured OKX history, not tuned to make backtests profitable.

### 6. Risk controls

- Keep Spot and Swap legs matched by base exposure; report hedge mismatch continuously.
- Use zero leverage in the Paper model; do not infer that delta-neutral means risk-free.
- Track funding income, spot PnL, swap PnL, fees, slippage, basis PnL and forced-exit loss separately.
- Include gap, spread-widening, depth-disappearance, API-staleness and venue-disruption stress cases.
- Reject a position if one leg cannot be closed at the modeled notional without exceeding its pre-registered impact limit.
- Never use a high funding rate alone as an entry signal.

## Implementation priorities (scoped, no production changes)

1. Extend the append-only public observation schema with depth and event-window snapshots.
2. Add historical funding-rate ingestion and distinguish forecast (nextFundingRate) from realized settlement rate.
3. Add depth-aware four-fill cost estimation; retain the existing top-of-book model as a baseline for comparison.
4. Add event-level PnL attribution and adverse-basis stress tests to the Paper ledger.
5. Evaluate fixed, pre-registered cost assumptions on chronological out-of-sample windows; do not optimize and score on the same data.
6. Keep the existing cash-and-carry sleeve separate from any cross-sectional funding relative-value experiment.

## Go / no-go interpretation

This research does not establish that the current OKX strategy is profitable. The existing scanner and ledger are research infrastructure. The earlier Spot strategy's negative backtests remain a reason not to promote it. The Funding strategy has not yet demonstrated prospective net profitability. Continue public-data collection and Paper validation only.

## Research source quality notes

- Alexander et al. is a peer-reviewed journal article but studies derivative arbitrage including options; use its cost-model lessons, not its strategy returns as a direct benchmark.
- Zhivkov is a 2026 peer-reviewed journal article, but the observation window is only eight days and the headline forced-exit statistic is specific to its simulation.
- He et al. and Gornall et al. are working papers/revisions; treat them as useful hypotheses and mechanisms, not settled consensus.
- Ruan and Streltsov is a working paper; the funding-window liquidity result motivates measurement, not a fixed universal trading blackout.

## Safety boundary

Public endpoints only. No API keys, private account data, withdrawals, transfers, Demo order placement, real orders, leverage, or Production changes. ordersEnabled=False remains mandatory.
