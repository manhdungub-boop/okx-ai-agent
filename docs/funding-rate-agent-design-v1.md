# OKX Funding Rate Agent — Design V1

## Status and safety boundary

This is an isolated design branch: `feature/funding-rate-paper-v1`.

- Read public OKX market-data endpoints only. No API key, account endpoint, private endpoint, or authenticated exchange client.
- Paper simulation only. There is no order-placement, transfer, withdrawal, margin-borrow, or leverage workflow.
- Do not modify the existing Spot feature branch, default branch, Cloudflare Worker, DNS, D1, or Production.
- Telegram is alert-only. Secrets, if later configured, must remain in GitHub Actions Secrets.
- No paid data providers or infrastructure are required.

## Objective

Find and rank potential positive-funding cash-and-carry opportunities on liquid USDT-margined perpetual swaps, then simulate the paired exposure:

1. Buy the matching eligible Spot asset.
2. Simultaneously short the matching USDT-margined perpetual swap.
3. Hold the matched notional through one or more funding settlements in the paper ledger.
4. Close both simulated legs and calculate realized PnL after fees, slippage, funding, and basis movement.

This is a research and paper-observation system, not a promise of arbitrage profit. A positive funding rate is not sufficient by itself.

## V1 universe

Include only instruments that pass all of these checks:

- Perpetual `SWAP`, live, USDT-settled / USDT-margined linear contract.
- Matching live `BASE-USDT` Spot instrument exists.
- Both legs pass minimum 24-hour liquidity and valid bid/ask checks.
- Funding rate, funding interval, mark/last/index prices, contract value and multiplier are valid.
- Exclude stablecoin-base pairs, leveraged tokens, delisted/pre-open instruments, non-crypto categories, and instruments with missing metadata.
- Fail closed on unknown contract metadata; do not guess contract sizing.

V1 intentionally focuses on positive funding only: long Spot + short Swap. Negative funding opportunities are reported as watch-only; V1 does not simulate borrowing Spot to short it.

## Public data sources

Use unauthenticated OKX V5 public endpoints:

- `GET /api/v5/public/instruments?instType=SWAP` — contract state, settlement currency, contract value and multiplier.
- `GET /api/v5/public/instruments?instType=SPOT` — matching Spot markets.
- `GET /api/v5/market/tickers?instType=SWAP` and `...SPOT` — last, bid, ask and 24-hour volume.
- `GET /api/v5/public/funding-rate?instId=...` — current/estimated funding rate and funding timestamps.
- `GET /api/v5/public/funding-rate-history?instId=...&limit=...` — realized funding observations for historical analysis.
- Optional public mark/index and open-interest endpoints may be added after the minimum viable scanner is tested.

No account or trading endpoints are in scope.

## Candidate scoring and hard gates

A candidate is eligible for paper entry only when all gates pass:

1. Positive funding rate is present and the next funding timestamp is valid.
2. Estimated funding interval is derived from exchange timestamps; never assume a fixed 8-hour interval.
3. Spot and Swap bid/ask spreads are below configurable limits.
4. Both legs have sufficient 24-hour quote volume and order-book depth (if depth is added).
5. Matching Spot and Swap notionals can be calculated from exchange contract metadata.
6. Estimated funding benefit over the planned holding horizon exceeds conservative round-trip fees, slippage, and a configurable safety buffer.
7. Mark/Index basis and recent basis volatility are below risk limits.
8. Data is fresh, complete, finite, and internally consistent.

Rank passing candidates by conservative net expected return, not by raw funding rate. If a required field is absent or stale, reject the candidate and record the reason.

## Paper accounting

Use a separate ledger, e.g. `data/funding_paper_ledger.json`, so Spot directional positions and funding-neutral paired positions cannot corrupt each other's balances.

Each paper position stores:

- instrument IDs and contract metadata snapshot;
- matched Spot quantity and Swap contract count / notional;
- entry timestamps and executable-side reference prices;
- estimated and subsequently realized funding rates and settlement timestamps;
- entry/exit fees and slippage for both legs;
- mark/index basis at entry, settlement and exit;
- gross funding, spot PnL, swap PnL, fees, slippage, net PnL;
- status, rejection/exit reason and immutable event history.

For a positive funding settlement, the short Swap leg receives approximately `swap_notional × realized_funding_rate`; the exact sign and contract notional must be validated against OKX contract metadata and the exchange's documented funding convention. The Spot leg itself receives no funding.

The simulator must use executable-side prices conservatively (ask to buy Spot, bid to close Spot; bid to open short Swap, ask to close Swap), not mid-price fills. Include fees and slippage on both legs. Do not treat an estimated funding rate as realized income.

## Risk controls (paper mode)

- No leverage; use a configurable small notional cap and reserve cash for both legs.
- Maximum one open paper pair per instrument; no duplicate entry on repeated scans.
- Maximum total paper notional and maximum concentration by underlying.
- Reject excessive spreads, stale data, abnormal basis, low liquidity, missing contract metadata, or imminent settlement when the snapshot is stale.
- Exit simulation if basis or combined mark-to-market loss breaches configured limits.
- Reconcile both legs atomically in the ledger; if either leg cannot be priced, mark the pair for review and do not report a completed PnL.
- Daily loss and drawdown limits stop new paper entries; alerts remain active.
- Never translate a paper signal into a real order.

## Automation and alerts

- First phase: manual `workflow_dispatch` and unit tests only.
- After tests pass: schedule at most hourly on GitHub Actions free tier; the workflow checks out this feature branch only.
- Every run records data timestamp, scan coverage, rejected candidates and reasons, open pairs, funding settlements and net paper PnL.
- Telegram alerts include instrument, current/estimated rate, next settlement time, spread/basis, estimated net after costs, confidence/data-quality flags, and the explicit label `PAPER ONLY — NO ORDERS`.
- Avoid repeat alerts by stable event keys (instrument + funding timestamp + alert type).

GitHub Actions is periodic automation, not a continuously running 24/7 process. The scanner must respect OKX public endpoint rate limits and use bounded concurrency/backoff.

## Test and release gates

Before enabling scheduled automation:

- Unit tests for funding sign convention, variable settlement intervals, contract sizing, fee/slippage, stale/missing data, basis movement, duplicate events, and ledger recovery.
- Fixture tests for linear USDT swaps and matching Spot symbols.
- No live or Demo order-placement tests.
- Public endpoint smoke test with no credentials.
- Verify that one failed leg or missing field cannot create a false positive candidate or a completed paper session.
- Review Telegram message redaction and ensure no secrets enter logs or artifacts.
- Run chronological funding-history replay with realized rates, not predicted rates; account for survivorship bias and unavailable historical Spot/Swap spreads.
- Keep results paper-only. A 30-day observation target is an evidence gate, not authorization for live trading.

## Implementation sequence

1. Build public-data client and strict SWAP/Spot universe matcher.
2. Add funding-rate normalization, interval calculation, candidate scoring and rejection reasons.
3. Add isolated funding paper ledger and paired-leg PnL accounting.
4. Add unit tests and deterministic fixtures.
5. Add manual-only GitHub Actions validation.
6. Inspect results and only then consider an hourly paper scan and Telegram alerts.

## Official API reference

- [OKX API V5 documentation](https://www.okx.com/docs-v5/en/)
