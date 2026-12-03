# Funding Forecast and Settlement Alignment — 2026-12-03

## Executive finding

The highest-value improvement in this iteration was not a new trading signal. It was correcting the association between the OKX funding-rate value and the settlement timestamp it describes.

OKX documents two distinct values:
- `fundingRate`: current-period rate, paired with `fundingTime`
- `nextFundingRate`: next-period estimate, paired with `nextFundingTime`

The scanner previously read `fundingRate` but labelled the opportunity with `nextFundingTime`. That can shift the assumed cash-flow event by one settlement interval and corrupt both candidate selection and later paper-ledger accounting.

The scanner now:
1. Uses `nextFundingRate` only when it exists and its matching `nextFundingTime` is still in the future.
2. Otherwise uses `fundingRate` only when its matching `fundingTime` is still in the future.
3. Rejects the record if neither rate has a valid future settlement.
4. Writes `fundingRateField` and `settlementTime` into each candidate for auditability.

This is a data-integrity correction, not a profitability enhancement claim.

## Research implications

### Funding-rate forecasting

A 2026 *International Review of Financial Analysis* paper by Emre Inan reports that double-autoregressive (DAR) models beat a no-change benchmark for one-step-ahead Bitcoin funding-rate forecasts on Binance and Bybit, but local predictability varies through time. This supports a research path of comparing simple persistence against rolling DAR-style forecasts and monitoring model stability; it does not establish that the forecasts generate net trading profit on OKX.

A 2026 study of cross-exchange perpetual funding markets finds time-varying integration and structural changes in volatility persistence across venues. Its sample and market coverage are not a substitute for OKX-specific prospective testing. Cross-venue funding dispersion should therefore be treated as context, not an automatic arbitrage signal.

Research on delayed marks and funding memory illustrates that funding, mark-price observation and executable depth interact in tail-risk events. Its sample is limited, so the numerical estimates should not be imported directly as production parameters. The robust lesson is to stress-test settlement cash flows and executable exit costs together.

### Practical forecast protocol

For each instrument and decision timestamp:
- Freeze the full public API response and local receipt timestamp.
- Keep current-period and next-period rate observations in separate columns.
- Forecast the next realized settlement only from fields available before that settlement.
- Compare at least three baselines: zero-change/persistence, rolling mean, and a regularized autoregressive/DAR candidate.
- Score forecast MAE, sign accuracy and calibration by regime; then score net paper PnL separately.
- Use chronological walk-forward splits and block-bootstrap confidence intervals; never randomly shuffle time-series rows.
- Do not trade a forecast merely because it is statistically better than baseline. It must exceed the complete round-trip cost and basis-risk hurdle.

## Current repository result

- Branch: `feature/funding-rate-paper-v1`
- Funding scanner run: [GitHub Actions run #13](https://github.com/manhdungub-boop/okx-ai-agent/actions/runs/47072343453)
- Commit: `5b31e49e17f9542b5f9ca71d4722305fa959f92d`
- Unit tests: 29 passed.
- Public scan: 558 SWAP instruments seen; 0 candidates passed the existing strict filters.
- Mode remains public-data/Paper-only; `ordersEnabled=False`.
- No production changes, private endpoints, API keys, leverage or real orders.

The zero-candidate result is not a defect by itself. The correct response is to preserve the no-trade decision unless prospective data demonstrate a positive net edge.

## Next implementation priorities

1. Add immutable raw funding snapshots with source timestamps and receipt timestamps.
2. Ingest public funding history, retaining both estimated and realized rate fields, settlement time and pagination cursors.
3. Build an event-time join that forbids using a settlement result before its timestamp.
4. Connect candidate lifecycle to the Paper Ledger with deterministic entry/exit timestamps, funding sign changes, missed settlements and idempotent recovery.
5. Add order-book depth and size-dependent slippage snapshots before changing candidate thresholds.
6. Run prospective Paper evaluation and compare forecasts with persistence and zero-rate baselines.

## Sources

- OKX, [Funding rate calculation and API field mapping](https://www.okx.com/en-us/help/okx-to-optimize-funding-rate-calculation) — current-period `fundingRate` and next-period `nextFundingRate` mapping.
- OKX, [API v5 documentation](https://www.okx.com/docs-v5/en/) — public funding rate and funding-rate history fields.
- Emre Inan, [Predictability of Funding Rates](https://www.sciencedirect.com/science/article/pii/S1057521926003911), *International Review of Financial Analysis* (November 2026), DOI: 10.1016/j.irfa.2026.105464.
- Zhivkov, [The Two-Tiered Structure of Cryptocurrency Funding Rate Markets](https://www.mdpi.com/2227-7394/14/2/346), *Mathematics* (2026), DOI: 10.3390/math14020346.
- Pindza & Mashele, [Delayed Marks, Funding Memory, and Forecasting Liquidation-Tail Risk in Crypto Perpetual Futures](https://www.mdpi.com/2571-9394/8/5/76), *Forecasting* (2026).

## Evidence limitations

These papers differ in venue, sample period, data frequency and research design. Some results are preprints or short-sample studies. Forecast predictability is not equivalent to a profitable executable strategy. All strategy decisions remain subject to OKX-specific prospective Paper evidence.
