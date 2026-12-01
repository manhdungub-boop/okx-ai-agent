# OKX Demo Futures Durable Execution Ledger — Design

Status: Draft, Preview-only. This document does not authorize order submission.

## Scope and hard boundaries

- Environment is OKX Demo Futures only. The exchange request adapter must use the official OKX API host and attach `x-simulated-trading: 1`.
- This ledger stores execution intent, approval, risk reservations, idempotency, monitoring, and audit state. It never stores API credentials, signs requests, performs exchange network I/O, or exposes a public route.
- The existing snapshot Durable Object namespace is not reused. This feature requires a new dedicated Preview-only SQLite Durable Object namespace after code review and cost verification.
- No live trading, withdrawals, cross margin, market orders, leverage changes, automatic cancel/replace, or automatic hedging.
- Each order requires a fresh human approval bound to an immutable proposal fingerprint. No standing approvals.
- This release is single-account and single-risk-scope only. No multi-account support is implied.

## Single atomic owner and scope identity

All intents and account-wide controls for one OKX Demo account + product/risk scope MUST be owned by exactly one named Durable Object instance. Resolve the object using one stable, versioned, deterministic name derived from a non-secret account-scope identifier; never create one object per intent, instrument, browser session, or request. The object must verify the supplied scope key against its configured scope before every operation. It is the sole authority for intent IDs, approval IDs, client order IDs, aggregate risk reservations, and entry-freeze state. Approval and rejection RPCs must independently verify the Cloudflare Access JWT against a pinned team issuer/JWKS URI, the exact application audience, and a configured reviewer email allowlist inside the Durable Object; caller-supplied reviewer identities are ignored. Missing Access configuration or unavailable/invalid JWKS fails closed.

No other Durable Object instance may accept or submit an intent for that scope. Any future multi-account design must define one serialized owner per account/risk scope and explicit cross-scope aggregation before it is enabled. Namespace-wide uniqueness must not be assumed: SQLite uniqueness and transactions apply only inside one object instance.

Required tests: two independently instantiated objects with different scopes cannot claim the same scope identity; all callers for the same scope resolve to the same named object; duplicate IDs and freeze state are enforced by the one owner; an alternate object cannot bypass the account's freeze.

## Immutable proposal

Persist a canonical JSON snapshot containing:
- environment = demo, product = SWAP, instrument allowlist key, isolated margin, limit order, side, size, price, contract metadata version, mark-price observation and timestamp;
- TP/SL trigger values and trigger-price type;
- complete Risk Engine decision and source snapshot identifiers/freshness;
- client order ID and attached-algo client order ID;
- policy version and exact order-body digest;
- account/risk scope identifier (non-secret opaque identifier).

Reject unknown fields, noncanonical decimals, duplicate IDs, stale market/account evidence, missing TP/SL, and any mismatch between risk decision, payload builder output, and signer input. Fingerprint the canonical immutable snapshot with SHA-256. Recompute and compare at every transition.

## Durable schema

Use dedicated SQLite tables:
- `execution_intents`: immutable intent ID, scope ID, fingerprint, canonical proposal JSON, instrument, proposed notional, client IDs, created/expiry timestamps, current state, reviewer and approval metadata, exchange order identifiers, order filled/remaining quantities, protection status/covered quantity, and last reconciliation timestamp.
- `execution_events`: append-only event ID, intent ID, state transition, timestamp, actor, fingerprint, bounded redacted details JSON.
- `execution_idempotency`: unique keys for approval and submission claims; unique client order IDs and attached-algo client IDs.
- `execution_reconciliation`: append-only exchange observations keyed by intent and observation ID, including parent order and attached-algo state observations.
- `execution_control`: singleton per-scope entry-freeze state, freeze reason, and timestamp.
- `execution_reservations`: one risk reservation per non-terminal intent, covering proposed notional and instrument; changed only within the same serialized transaction as state transitions.

Enforce unique constraints for intent ID, approval ticket ID, client order ID, algo client order ID, and idempotency keys within the single authoritative object. Add triggers preventing UPDATE/DELETE on event and reconciliation tables. Never log credentials, signatures, passphrases, authorization headers, or full account responses.

## Atomic operations, reservations, and state machine

All state-changing operations must run inside Durable Object SQLite `transactionSync` (or an equivalent documented atomic transaction), with time checked inside the transaction after lock acquisition. The transaction callback must be synchronous and must not perform network I/O or await.

At proposal/risk acceptance, create a reservation before the intent can become `AWAITING_APPROVAL`. The reservation is the unfilled parent-order remainder plus fills not yet reflected in the reconciled position snapshot. When a verified observation reports cumulative filled notional `F`, remaining parent-order notional `R`, and reconciled filled notional `C`, update the reservation atomically to `R + max(0, F - C)`; if the position snapshot does not yet confirm the filled contracts and side, use `C = 0`. `C` is the original fill notional whose contracts are independently matched to the same instrument and side in the fresh account-position snapshot. Current mark-to-market position notional is tracked separately for risk exposure and may differ from original fill notional. The observation must identify the same order by `clOrdId`; all values must be nonnegative and `F + R` must not exceed approved notional. A fill counts as reconciled only when a fresh, verified account-position observation confirms its contracts and side. Each intent stores a separate `reserved_notional_usdt`. Its reservation is the unfilled parent-order notional plus cumulative filled notional not yet represented by the latest verified position snapshot. A fill counts as reconciled only when a fresh, verified account position snapshot taken after that fill confirms the corresponding position quantity and side; current mark-to-market position notional may legitimately differ from original average-fill notional and MUST NOT be compared for equality; for a terminal parent, a fresh verified zero-position snapshot confirms the exposure has been closed and releases the residual fill reservation. A terminal order with fills but without that position reconciliation retains the unreflected filled amount as a reservation. The ledger updates this amount atomically with each append-only reconciliation observation. Active reservations include pre-submit/live states and terminal `FILLED`/`CANCELED` intents while their stored reservation remains greater than zero. The aggregate check sums positions plus reservations; the same instrument may appear in both terms for one existing partially filled intent, but a new intent for that instrument remains blocked. Expired `AWAITING_APPROVAL` or `APPROVED` intents must atomically transition to `EXPIRED`, append an event, and release the reservation before another proposal is admitted. A timeout never releases exposure. Any post-claim `UNKNOWN` outcome immediately freezes new entries for the entire account/risk scope. The freeze remains while the order is unresolved or live; it may be cleared only after read-only reconciliation proves a terminal parent and either a verified flat position or fully protected, reconciled remaining exposure, and no other active intent or reservation remains.

The `APPROVED -> SUBMITTING` claim MUST, in the same serialized transaction, re-check the aggregate risk limits using reconciled positions plus every positive active reservation in this scope, with overlapping position/reservation notional intentionally representing distinct exposure portions (filled-and-reconciled versus unfilled or not-yet-reconciled). Re-check aggregate notional/exposure, maximum concurrent positions, duplicate-instrument rules, current entry-freeze state, and the proposal fingerprint. If any limit is exceeded, reject the claim and preserve the reservation/freeze state. This closes the race where two separately approved intents could each pass against the same stale account snapshot. The check and claim cannot be split across objects or transactions.

Allowed transitions:
- `PROPOSED -> RISK_PASSED -> AWAITING_APPROVAL`
- `AWAITING_APPROVAL -> APPROVED` only after authenticated reviewer identity, exact confirmation phrase, unexpired ticket, one-time atomic consumption, and matching fingerprint.
- `AWAITING_APPROVAL | APPROVED -> REJECTED` only after authenticated reviewer identity, exact `REJECT <intentId>` confirmation, matching fingerprint, and atomic reservation release; expiry transitions to `EXPIRED` without reviewer action.
- `APPROVED -> SUBMITTING` only through the atomic reservation/risk re-check and one-time claim immediately before the only allowed network POST.
- `SUBMITTING -> ACKNOWLEDGED | REJECTED | UNKNOWN`
- `UNKNOWN -> ACKNOWLEDGED | REJECTED | PARTIALLY_FILLED | FILLED | CANCELED` only after read-only lookup by the exact `clOrdId` and a verified exchange observation; `REJECTED` is valid only with zero filled exposure.
- `ACKNOWLEDGED -> PARTIALLY_FILLED | FILLED | CANCELED` only from verified exchange observations.
- `PARTIALLY_FILLED -> FILLED | CANCELED | PARTIALLY_FILLED_UNPROTECTED` only from verified exchange observations; cancellation must preserve recorded filled quantity and protection status.
- `PARTIALLY_FILLED_UNPROTECTED` and `PROTECTION_FAILED` remain blocked states. Read-only observations may update cumulative filled quantity, remaining parent quantity, parent order status, and attached-algo protection status without clearing the freeze.
- A verified exchange observation may record the parent order as terminal (`FILLED`, `CANCELED`, or `REJECTED`) from an allowed prior state. `ACKNOWLEDGED` with zero fills is not a protection failure merely because an attached algo order has not yet been created; OKX activates attached TP/SL after the parent fills. Missing protection is actionable only after exposure exists or protection should already be active. The freeze may be cleared when the parent is terminal, the position is freshly reconciled, and either (a) the verified position is flat (zero notional), or (b) live accepted TP/SL covers the entire remaining position and the position matches cumulative fills. If any condition is unknown, stale, missing, or mismatched, the freeze remains.
- `ACKNOWLEDGED` live orders must be durably monitored and reconciled read-only until terminal state. Monitoring resumes after object restart using persisted non-terminal intents and scheduled alarms. If monitoring fails, data becomes stale, or the alarm cannot be scheduled, freeze new entries immediately and record the failure.
- Any missing, rejected, canceled, stale, or unverified attached TP/SL protection transitions to `PROTECTION_FAILED` or `PARTIALLY_FILLED_UNPROTECTED`, as appropriate.

No transition may be inferred from a timeout alone. Never repeat a POST because a response was lost. If submission is unresolved, keep `UNKNOWN` and reconcile read-only by `clOrdId`. If a partial fill has no confirmed protection, set `PARTIALLY_FILLED_UNPROTECTED`, freeze all new entries for the entire account/risk scope, expose filled quantity and unprotected exposure, and require human remediation in the OKX Demo UI followed by read-only reconciliation. The system must not cancel, amend, or hedge automatically. A human action in the exchange UI is not considered successful until independently reconciled.

## Protection verification and monitoring

Parent-order attachment parameters are not proof that protection is active. After submission, use read-only exchange endpoints to locate the attached algo order and verify its live/accepted state, trigger types/prices, instrument, side, and covered quantity against the actual position. Continue reconciliation while the parent order remains fillable and while any position remains open. Detect later partial fills, canceled/rejected protection, and changes in covered quantity. Do not clear an entry freeze merely because TP/SL parameters were present in the original POST.

## Execution boundary

The future execution coordinator may call the signer only after:
1. the proposal is validated by the payload builder;
2. the Risk Engine passes using fresh reconciled Demo state;
3. the Human Approval Gate consumes the one-time approval;
4. the ledger atomically re-checks risk reservations and claims `SUBMITTING` for the exact fingerprint and `clOrdId`;
5. the order body is byte-identical to the approved body.

The signer remains fixed to `POST /api/v5/trade/order`; the client must use the OKX Demo header and fixed official host. The Durable Object never receives credentials. The network coordinator must not expose a general-purpose proxy.

## Recovery, observability, and fail-closed behavior

- Persist state before network I/O. A process restart after the durable `SUBMITTING` claim is treated as unknown until read-only exchange reconciliation.
- Persist next reconciliation due time and resume non-terminal order monitoring after restart. Monitoring is required until verified terminal state and, where a position remains, verified protection.
- Reject duplicate or altered approval, client order, and idempotency keys.
- A second POST is never permitted for an intent already claimed as `SUBMITTING`, `UNKNOWN`, or acknowledged.
- If the exchange order is absent, retain unresolved status until bounded read-only reconciliation policy reaches a definitive result; do not auto-resubmit.
- Any storage, clock, OIDC, risk data, market data, exchange response, monitoring, or protection verification failure blocks new entries for the whole account/risk scope.
- Audit history is append-only and queryable by intent ID.
- Do not automatically clear a scope-wide freeze based only on a single intent's state; clear it only after all affected non-terminal intents and positions have been reconciled.

## Required tests before integration

1. Restart persistence for intent, approval, reservations, freeze state, event history, and exchange observations.
2. Concurrent approvals: exactly one succeeds; invalid, expired, wrong-audience, wrong-issuer, non-allowlisted, or unverifiable Cloudflare Access JWTs cannot approve or reject, including through direct Durable Object RPC.
3. Expiry while waiting for the SQLite transaction lock.
4. Fingerprint mutation between proposal, approval, and submission is rejected.
5. Duplicate approval and submission idempotency keys are rejected or return the exact original result without a second write; expired approvals transition to `EXPIRED` and release reservations atomically.
6. Two concurrent intents cannot exceed aggregate exposure, concurrent-position, or duplicate-instrument limits; reservation check and claim are atomic. Include fills observed before the next position snapshot, partially filled orders with fills already reflected in positions, terminal filled/canceled orders awaiting a position snapshot, and verified-flat terminal closure to prove reservations neither undercount nor double-count exposure.
7. Two object instances cannot bypass a scope-wide freeze or create duplicate scope identifiers.
8. Crash after the durable `SUBMITTING` claim but before/after POST remains `UNKNOWN`, freezes new entries, and never triggers a second POST; only verified terminal reconciliation may clear the freeze.
9. Reconciliation by `clOrdId` transitions unknown live, partially filled, filled, rejected, and canceled orders correctly.
10. Acknowledged live orders are monitored through later partial fills and terminal state; monitoring resumes after restart; monitoring failure freezes entries.
11. Partial fill without verified live TP/SL covering the actual position freezes new entries.
12. Parent order must be terminal and position reconciled before an unprotected-state freeze can clear; allow a verified flat-position path without requiring an inactive TP/SL order, while requiring live protection for non-flat positions.
13. Missing/rejected/canceled TP/SL becomes `PROTECTION_FAILED` and only verified human remediation can clear the freeze.
14. Append-only triggers reject event and reconciliation mutation.
15. No credentials or signed headers appear in persisted data, logs, responses, or audit.
16. Cloudflare Workers/DO compatibility is validated in a local Preview harness without deploying or binding production resources.

## Release gates

This PR must remain Draft until independent review is clean, tests pass, and the end-to-end Demo Preview harness proves the exact approval-to-reconciliation path. Before any Preview deployment, verify Workers pricing/usage is genuinely zero-cost and create a new isolated namespace with no production bindings. No merge, deployment, secret provisioning, or order submission is authorized by this specification.
