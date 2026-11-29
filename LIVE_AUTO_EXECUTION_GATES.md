# Live Futures Auto Mode — Safety-Gated Rollout Plan

Status: DESIGN ONLY. Live trading is disabled. No exchange order may be submitted by this plan.

## User-selected target (not an execution authorization)
- Target mode: automatic Futures execution after all gates pass.
- Planned experimental capital: 2,000,000 VND.
- This is a budget ceiling supplied by the user, not a verified OKX account balance or an instruction to deposit, convert, transfer, or trade funds.
- The system must obtain the actual USDT equity from an authenticated account snapshot. It must not infer USDT from VND using a hard-coded exchange rate.

## Non-negotiable safety invariants
1. Default-deny execution: no order path is enabled by configuration default, import side effect, or environment fallback.
2. Keep the current Preview branch isolated. Do not modify Production Workers, DNS, D1, public website, or production secrets.
3. Keep API credentials out of source, Git history, logs, browser/client requests, and ChatGPT. Use a protected secret manager/runtime binding.
4. Never grant Withdraw. Read-only credentials are used for account reconciliation. Trade permission, if ever approved, belongs to a dedicated restricted key and must be introduced only in a separately reviewed change.
5. No live order placement, cancellation, transfer, or withdrawal during this phase.
6. A separate explicit user approval is required before enabling any live execution capability. Choosing Auto mode alone is not that approval.
7. Any missing, stale, inconsistent, or unauthenticated input must fail closed and block execution.

## Required release gates (all must pass)
- G0 — Accounting integrity: reconcile fills, realized PnL, trading fees, funding, bills, settled/closed PnL, equity snapshots, and duplicate events. Unknown/unmatched ledger rows block the risk state.
- G1 — Demo verification: use a dedicated OKX Demo key with Read-only permission; validate signatures, timestamps, pagination, rate limits, symbol metadata, isolated margin, position mode, and account/position snapshots. No real-money credentials.
- G2 — Risk engine: verify contract sizing, tick/lot/minimum sizes, fee and funding reserves, liquidation-distance checks, max notional, aggregate exposure, daily/weekly loss stops, drawdown stops, stale-data rejection, and kill switch.
- G3 — Simulation: deterministic replay and paper execution with partial fills, rejected orders, price gaps, network timeouts, duplicate requests, restart/recovery, and reconciliation. Report net-of-fee/funding results; no return guarantee.
- G4 — Operational controls: durable idempotency, append-only audit trail, trusted operator identity, short-lived approval tickets, replay protection, monitoring, alerts, and tested emergency stop.
- G5 — Independent review: security review, dependency review, CI green on the exact candidate commit, rollback plan, and explicit scope-limited approval.
- G6 — Live enablement: separate reviewed implementation and explicit user confirmation immediately before activation. Until then, the live adapter must be absent or unreachable.

## Capital and risk policy
The 2,000,000 VND amount is only a maximum intended experiment budget. Before any live phase, the user must verify the account balance and agree to a risk budget in the account's settlement currency (USDT). Do not assume all funds are available margin. Do not automatically deposit, convert, transfer, or increase capital.

Risk limits must be configurable, validated server-side, versioned, and covered by tests. Proposed limits must be presented for review rather than silently activated. The risk engine must size positions from the smallest of: available margin, per-trade risk budget, instrument limits, and aggregate exposure headroom. If a valid protective stop cannot be placed/maintained, reject the trade.

## Implementation sequence
1. Finish and independently verify Demo history/accounting reconciliation.
2. Add a paper-execution simulator behind an execution interface whose default implementation always rejects submission.
3. Add contract-specific sizing and scenario tests using current instrument metadata and conservative fee/funding assumptions.
4. Add operational monitoring, kill switch, and restart/reconciliation tests.
5. Produce a release evidence report for review.
6. Only after a distinct approval, consider a separate Live adapter PR. Do not merge or deploy automatically.

## Current repository boundary
Existing OKX public market-data and Demo read-only adapters remain read-only. The Futures risk evaluator is a proposal validator, not an exchange execution engine. No live trading adapter or live account access is authorized by this document.
