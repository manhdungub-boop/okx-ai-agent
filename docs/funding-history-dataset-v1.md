# Funding history dataset v1 — Paper research only

## Purpose

Collect OKX public funding-rate history for a small, liquid pilot universe (BTC, ETH and SOL USDT perpetual swaps) so the next research step can analyze realized funding sequences and establish forecasting baselines. This is a data-validation step, not a profitability claim or a trading signal.

## Source and fields

The collector uses `GET /api/v5/public/funding-rate-history` with `instId` and `limit=400`. OKX documents a maximum of three months of history, a maximum page size of 400, and a rate limit of 10 requests per 2 seconds per IP + instrument ID. Each history record can contain:

- `fundingRate`: exchange-reported rate; its interpretation depends on `method`
- `realizedRate`: actual funding rate applied at settlement
- `fundingTime`: settlement timestamp in milliseconds
- `method`: exchange-reported funding mechanism (`current_period` / `next_period`)
- `formulaType`: exchange-reported calculation metadata

The collector preserves the exchange-reported rate and realized rate separately. Because the history endpoint does not provide the original timestamp at which each funding estimate was published, the collector never labels its historical `fundingRate` as a point-in-time forecast. It remains in `reportedFundingRate`; `forecastFundingRate` is null until a separate prospective snapshot has a trustworthy observation timestamp. This avoids scoring a value that may already reflect the settlement outcome. Records are keyed by `(instId, fundingTimeMs)` and appended to JSONL without rewriting existing records.

## Important timing limitation

`collectedAt` records when this agent retrieved the historical endpoint. It is **not** the original timestamp when OKX first published the forecast. Therefore, this history is suitable for analyzing realized funding sequences and building prior-rate baselines, but not for validating forecast skill. It is not a complete point-in-time market snapshot and must not be used to claim a real-time forecasting backtest without additional timestamped snapshots collected prospectively.

The next research stage must:

1. Validate the response fields and coverage across several settlement intervals.
2. Build chronological persistence and EWMA baselines from prior realized rates only.
3. Add prospective timestamped snapshots of the public funding-rate endpoint, preserving `ts`, `fundingTime`, `nextFundingTime`, `fundingRate` and `nextFundingRate` separately.
4. Join each prospective forecast to the later realized settlement using the exact settlement timestamp.
5. Report MAE/RMSE, directional accuracy, sample size, missingness and regime splits; do not infer profitability from forecast error alone.

## Safety and retention

- Public endpoints only; no API key, private account endpoint or order endpoint.
- `mode=RESEARCH_PAPER_ONLY`; `ordersEnabled=false`.
- The workflow artifact is retained for seven days. It is not durable long-term storage; a persistent research store must be designed separately before relying on multi-week accumulation.
- Initial pilot universe is BTC, ETH and SOL only. It is not yet the all-market production universe.

## Baseline evaluation

`funding_forecast_eval.py` compares two fixed one-step-ahead baselines—last realized funding (persistence) and EWMA with a predeclared alpha of 0.20—using only prior realized settlements as model inputs. It scores a forecast against realized settlement only when a prospective observation includes `observedAtMs`, the exact settlement timestamp, and a forecast timestamped strictly before settlement. Historical `fundingRate` from the archive is not used as a forecast target because its publication time is unavailable. Metrics include MAE, RMSE, mean error and sign accuracy. Alpha is not optimized on the evaluation sample. Forecast error is not a measure of net trading profitability; a later economic test must include execution costs, basis PnL, funding timing and fill uncertainty.
