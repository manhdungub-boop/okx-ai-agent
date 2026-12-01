# OKX Demo Futures Durable Execution Ledger — Design

Status: Draft, Preview-only. This document does not authorize order submission.

## Scope and hard boundaries

- Environment is OKX Demo Futures only. The exchange request adapter must use the official OKX host and attach `x-simulated-trading: 1`.
- This ledger stores execution intent, approval, idempotency, and audit state. It never stores API credentials, signs requests, performs network I/O, or exposes a public route.
- The existing snapshot Durable Object namespace is not reused. This feature requires a new dedicated Preview-only SQLite Durable Object namespace after code review and cost verification.
- No live trading, withdrawals, cross margin, market orders, leverage changes, cancel/replace, or automatic hedging.
- Each order requires a fresh human approval bound to an immutable proposal fingerprint. No standing approvals.

## Immutable proposal

Persist a canonical JSON snapshot containing:
- environment = demo, product = SWAP, instrument allowlist key, isolated margin, limit order, side, size, price, contract metadata version, mark-price observation and timestamp;
- TP/SL trigger values and trigger-price type;
- complete Risk Engine decision and source snapshot identifiers/freshness;
- client order ID and attached-algo client order ID;
- policy version and exact order-body digest.

Reject unknown fields, noncanonical decimals, duplicate IDs, stale market/account evidence, missing TP/SL, and any mismatch between risk decision, payload builder output, and signer input. Fingerprint the canonical immutable snapshot with SHA-256. Recompute and compare at every transition.

## Durable schema

Use dedicated SQLite tables:
- `execution_intents`: immutable intent ID, fingerprint, canonical proposal JSON, client IDs, created/expiry timestamps, current state, reviewer and approval metadata, exchange order identifiers, and last reconciliation timestamp.
- `execution_events`: append-only event ID, intent ID, state transition, timestamp, actor, fingerprint, bounded redacted details JSON.
- `execution_idempotency`: unique keys for approval and submission claims; unique client order IDs.
- `execution_reconciliation`: append-only exchange observations keyed by intent and observation ID.

Enforce unique constraints for intent ID, approval ticket ID, client order ID, algo client order ID, and idempotency keys. Add triggers preventing UPDATE/DELETE on event and reconciliation tables. Never log credentials, signatures, passphrases, authorization headers, or full account responses.

## Atomic operations and state machine

All state-changing operations must run inside Durable Object SQLite `transactionSync` (or an equivalent documented atomic transaction), with time checked inside the transaction after the lock is acquired.

Allowed transitions:
- `PROPOSED -> RISK_PASSED -> AWAITING_APPROVAL`
- `AWAITING_APPROVAL -> APPROVED` only after authenticated reviewer identity, exact confirmation phrase, unexpired ticket, one-time atomic consumption, and matching fingerprint.
- `APPROVED -> SUBMITTING` through a one-time atomic claim immediately before the only allowed network POST.
- `SUBMITTING -> ACKNOWLEDGED | REJECTED | UNKNOWN`
- `UNKNOWN -> ACKNOWLEDGED | REJECTED | PARTIALLY_FILLED | FILLED` only after read-only lookup by the exact `clOrdId`.
- `ACKNOWLEDGED -> PARTIALLY_FILLED | FILLED | CANCELED` only from verified exchange observations.
- `PARTIALLY_FILLED -> FILLED | PARTIALLY_FILLED_UNPROTECTED`.
- Any missing, rejected, or unverified attached TP/SL protection transitions to `PROTECTION_FAILED`.

No transition may be inferred from a timeout alone. Never repeat a POST because a response was lost. If submission is unresolved, keep `UNKNOWN` and reconcile read-only by `clOrdId`. If a partial fill has no confirmed protection, set `PARTIALLY_FILLED_UNPROTECTED`, freeze all new entries, expose filled quantity and unprotected exposure, and require human remediation in the OKX Demo UI followed by read-only reconciliation. The system must not cancel, amend, or hedge automatically.

## Execution boundary

The future execution coordinator may call the signer only after:
1. the proposal is validated by the payload builder;
2. the Risk Engine passes using fresh reconciled Demo state;
3. the Human Approval Gate consumes the one-time approval;
4. the ledger atomically claims `SUBMITTING` for the exact fingerprint and `clOrdId`;
5. the order body is byte-identical to the approved body.

The signer remains fixed to `POST /api/v5/trade/order`; the client must use the OKX Demo header and fixed official host. The Durable Object never receives credentials. The network coordinator must not expose a general-purpose proxy.

## Recovery, observability, and fail-closed behavior

- Persist state before network I/O. A process restart after `SUBMITTING` is treated as unknown until read-only exchange reconciliation.
- Reject duplicate or altered approval, client order, and idempotency keys.
- A second POST is never permitted for an intent already claimed as `SUBMITTING`, `UNKNOWN`, or acknowledged.
- If the exchange order is absent, retain unresolved status until bounded read-only reconciliation policy reaches a definitive result; do not auto-resubmit.
- Any storage, clock, OIDC, risk data, market data, exchange response, or protection verification failure blocks new entries.
- Audit history is append-only and queryable by intent ID.

## Required tests before integration

1. Restart persistence for intent, approval, event history, and exchange observations.
2. Concurrent approvals: exactly one succeeds.
3. Expiry while waiting for the SQLite transaction lock.
4. Fingerprint mutation between proposal, approval, and submission is rejected.
5. Duplicate approval and submission idempotency keys are rejected or return the exact original result without a second write.
6. Crash after the durable `SUBMITTING` claim but before/after POST remains `UNKNOWN`; no automatic second POST.
7. Reconciliation by `clOrdId` transitions unknown live orders correctly.
8. Partial fill without verified TP/SL freezes new entries.
9. Missing/rejected TP/SL becomes `PROTECTION_FAILED`.
10. Append-only triggers reject event and reconciliation mutation.
11. No credentials or signed headers appear in persisted data, logs, responses, or audit.
12. Cloudflare Workers/DO compatibility is validated in a local Preview harness without deploying or binding production resources.

## Release gates

This PR must remain Draft until independent review is clean, tests pass, and the end-to-end Demo Preview harness proves the exact approval-to-reconciliation path. Before any Preview deployment, verify Workers pricing/usage is genuinely zero-cost and create a new isolated namespace with no production bindings. No merge, deployment, secret provisioning, or order submission is authorized by this specification.
