# OKX Demo Futures Execution Engine — Design and Implementation Plan

Status: DESIGN / DRAFT ONLY. No order submission is implemented or enabled by this document.

## Objective
Build a strictly Demo-only execution path that can eventually place one user-approved OKX Demo Futures limit order, then reconcile its lifecycle. This is not authorization for live trading or unattended execution.

## Current verified boundary
- Existing Worker HTTP handler returns 404; scheduled path performs read-only snapshots only.
- Existing Worker account client and WebCrypto signer expose fixed GET-only methods.
- Existing Futures risk engine validates proposals but does not submit orders.
- Existing ApprovalGate supports immutable payload fingerprints and authenticated human approval, but the generic approval and strategy ledgers use separate SQLite connections.
- No order submit, cancel, amend, open-order reconciliation, or fill reconciliation path is wired into the Worker runtime.
- No Worker secrets, DO namespace binding, Preview route, or order execution runtime is provisioned.

## Non-negotiable invariants
1. Hard-code the sole exchange base URL to `https://openapi.okx.com`; Demo requests must include `x-simulated-trading: 1`. No configurable production host or fallback.
2. Require explicit `mode === "demo"`, dedicated Demo credentials, and a server-side configuration kill switch that defaults OFF.
3. Never accept API credentials from browser/client payloads or log credentials, signatures, passphrases, request headers, or raw private responses.
4. No withdraw, transfer, deposit, amend, or cancel capability in the first increment. No batch orders, market orders, bots, or autonomous entries.
5. First supported order: one SWAP limit order, isolated margin, allowlisted instrument, explicit side and position side, bounded size/price, unique persisted client order ID.
6. Every order must bind to an immutable proposal fingerprint, current market/account/risk snapshot, exact contract metadata, stop-loss and take-profit plan, policy version, reviewer identity, expiry, and one-use approval.
7. Approval must be server-authenticated through Cloudflare Access configured with the Google identity provider; verify the Access JWT against a pinned Access issuer/JWKS, exact application audience, and reviewer email allowlist inside the Durable Object. The browser cannot supply reviewer identity.
8. Do not consume approval in a separate SQLite transaction from the order intent/audit write. Use one durable execution ledger and atomic state transitions. A network call cannot be made inside a DB transaction; persist SUBMITTING + idempotency key first, submit once, then reconcile by clOrdId after timeout/restart before any retry.
9. Fail closed on stale/missing market data, stale account state, unknown instrument metadata, unsupported position mode, margin mismatch, risk-limit breach, approval mismatch/expiry/replay, clock skew, ambiguous exchange response, or reconciliation gap.
10. Production credentials, hosts, Workers, DNS, D1, DO namespaces and AI Thuc Chien resources remain untouched.

## Verified OKX API facts
- Official OKX V5 documentation identifies Demo REST host `https://openapi.okx.com` and requires `x-simulated-trading: 1` on Demo requests.
- Place-order endpoint is `POST /api/v5/trade/order`; authenticated Demo API key must have Trade permission.
- The first adapter must use a fixed path allowlist and sign the exact timestamp + HTTP method + request path + serialized body with HMAC-SHA256. Validate current official docs and exact SWAP fields before implementation.
- Demo and production use the same REST hostname; therefore the simulated-trading header and an explicit Demo-only signer/config guard are mandatory, and production mode must be structurally impossible.

## Implementation phases
### Phase A — Execution contract and signing
- Add a separate Demo write signer; do not widen the existing read-only signer.
- Fixed allowlist initially includes only `POST /api/v5/trade/order` and read-only order lookup by `clOrdId` / order ID for reconciliation.
- Reject arbitrary URL, path, method, headers, body properties, and instrument IDs.
- Validate request/response content type, body size, timeout, redirect policy, exchange top-level code and per-order `sCode`.
- Use bounded `expTime` where supported; never blindly retry a POST after timeout.

### Phase B — Proposal, sizing and protection
- Derive contract size using current trusted instrument metadata: ctVal, ctMult, ctValCcy, lotSz, minSz, tickSz and settlement currency.
- Validate isolated margin, Futures account mode, supported position mode, leverage cap, available equity, aggregate exposure, daily/weekly loss and drawdown limits.
- Compute conservative fee/funding reserves and liquidation buffer.
- Before submission, validate exchange-supported SL/TP parameters against trusted instrument metadata, tick size, trigger-price type, and directional ordering. If parameter validation fails, do not submit. After submission, reconcile the parent order by `clOrdId`, then independently query the attached algo order by its persisted `attachAlgoClOrdId`. Protection is active only when the exchange confirms the algo order is live/active (not canceled, failed, or merely accepted), its trigger parameters match the immutable proposal, and its covered contract quantity is at least the currently open position quantity. Parent attachment parameters or a parent acknowledgement alone never prove active protection; until the separate algo lookup confirms coverage, the order is not considered protected. If post-submit protection verification fails, enter `PROTECTION_FAILED`, block all new entries, alert the reviewer, and require a human to inspect and remediate the position in the OKX Demo UI. Do not auto-cancel, amend, or place a hedge; those actions require a separately designed and approved flow.
- Default policy remains conservative: BTC/ETH USDT swaps only, limit orders only, isolated margin, leverage <= 2, notional <= 25 USDT, modeled loss <= 0.25 USDT, stale market cutoff <= 30s. These are code defaults to be reviewed, not guaranteed safe limits.

### Phase C — Approval and durable lifecycle
- Persist proposal, fingerprint, policy version, reviewer ticket, one-use approval and unique clOrdId.
- Human must see the exact order summary and type the exact confirmation phrase for each order.
- Track parent-order lifecycle and position-protection status as separate facts; a terminal parent state does not imply a safe or flat position. Parent lifecycle transitions are `SUBMITTING -> ACKNOWLEDGED / UNKNOWN / REJECTED`, `UNKNOWN -> ACKNOWLEDGED / REJECTED / PARTIALLY_FILLED / FILLED / CANCELED` only after read-only lookup by `clOrdId`, `ACKNOWLEDGED -> PARTIALLY_FILLED / FILLED / CANCELED`, and `PARTIALLY_FILLED -> PARTIALLY_FILLED / FILLED / CANCELED`. Protection status is independently `UNVERIFIED / PROTECTED / PARTIALLY_FILLED_UNPROTECTED / PROTECTION_FAILED`. A canceled parent first observed with nonzero cumulative fills and no confirmed live algo coverage must remain frozen and be represented as unprotected exposure (`PARTIALLY_FILLED_UNPROTECTED` or `PROTECTION_FAILED`); do not treat `CANCELED` as proof that no position exists. Reconciliation may record further fills, parent terminal state, and protection changes while unprotected, but cannot clear the freeze until the parent is terminal, the actual net position is reconciled against both opening and closing fills (including manual Demo-UI remediation), and any remaining nonzero position is fully covered by a live accepted TP/SL algo. A verified-flat position may clear the freeze after terminal parent state even when the parent had nonzero cumulative fills, but only when read-only position and fill/history evidence proves the net exposure is zero. Cancellation is only recorded from verified exchange observations and this phase does not initiate cancellation.
- On timeout or `UNKNOWN`, query by `clOrdId` and reconcile. If lookup finds a live order, transition `UNKNOWN -> ACKNOWLEDGED` (or `PARTIALLY_FILLED` / `FILLED` / `CANCELED` when that is the exchange-reported state); if lookup finds no order, preserve an unresolved state until a bounded, repeated read-only reconciliation policy proves the outcome. Never resubmit solely because a request timed out. All accepted live orders must be durably monitored and reconciled repeatedly while they remain fillable and while any position remains open; resume monitoring after restart. If monitoring fails or observations become stale, freeze new entries. Reconciliation must independently query the attached algo order, validate its live state and trigger parameters, and compare covered size to the actual current position size on every relevant cycle. A later partial fill whose active TP/SL protection is not confirmed to cover the filled quantity is explicitly `PARTIALLY_FILLED_UNPROTECTED`; freeze new entries, surface filled size and unprotected exposure, notify the human reviewer, and require manual remediation in the Demo UI followed by read-only reconciliation. Keep the freeze while the parent order can still fill; clear it only after the parent is terminal and the position plus live protection are fully reconciled. Do not assume cancel/amend/hedge is available or perform any of those actions automatically.
- Store append-only events and reconcile order status, fills, fees, funding, positions and equity after each accepted order.
- Cancellation is explicitly out of scope until a separate human-approved cancel flow exists.

### Phase D — Preview runtime and release gates
- Add tests for invalid signatures, production host rejection, missing Demo header, wrong key mode, replay, duplicate clOrdId, expired approval, stale price/account, min-size/tick rounding, exchange reject, timeout-after-accept, partial fill, restart, duplicate fills, and mismatched position state.
- Use Cloudflare Access backed by Google sign-in and independently verify the Access JWT inside the Durable Object; keep public HTTP inaccessible until all gates pass.
- Prove actual Workers usage model is free and no billable resource is created before any deployment.
- Provision Demo Trade credentials only in Cloudflare secret manager after code review; never paste them into chat or source.
- First end-to-end Demo order requires the user to review and explicitly approve the exact proposal immediately before submission.

## Acceptance criteria
- Tests reject production-mode configuration and any request lacking Demo credentials or the simulated-trading header. An explicitly authorized Demo integration test may use the shared `openapi.okx.com` host only with Demo credentials and `x-simulated-trading: 1`.
- A valid but unapproved proposal cannot call the exchange.
- Repeated approval or duplicate request cannot create a second order.
- Unknown POST outcome is reconciled by `clOrdId`; a live order can transition `UNKNOWN -> ACKNOWLEDGED`, and no resubmission occurs while the outcome is unresolved.
- Partial fills without separately confirmed live algo SL/TP coverage enter `PARTIALLY_FILLED_UNPROTECTED`, block new entries, alert the human, and remain blocked until manual Demo-UI remediation is independently reconciled. For a terminal canceled parent, reconcile net exposure from opening and closing fills; a verified flat position can clear the freeze, while a nonzero remaining position requires active TP/SL coverage.
- A rejected or unverified attached SL/TP enters `PROTECTION_FAILED`; the system never reports protection as active until exchange reconciliation confirms it.
- SL/TP protection is verified before the system reports an order as protected.
- Restart preserves ticket, order intent, audit and lifecycle.
- Independent security review and CI are clean on the exact commit.
- No Production change, live key, real-money order, or paid resource.

## Explicitly not authorized
Live trading, automatic trading without per-order approval, market orders, withdrawals, transfers, API secret disclosure, Production deployment, public route activation, and paid Cloudflare usage.
