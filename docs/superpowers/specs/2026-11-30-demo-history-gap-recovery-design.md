# Demo HISTORY_GAP Recovery Approval Preflight — Design

## Intent
Prepare a cryptographically verified, exact-scope approval payload for an operator-only recovery of a Demo history gap. The preflight must bind the signed evidence package to the trusted Demo account scope and the current persisted gap state before any approval ticket can be issued.

## Goals
- Re-run the existing signed-evidence validator using caller-supplied trusted keys and trusted sources.
- Require the configured account scope, stream key, lower bound, upper bound, and current gap state to match exactly.
- Return a deterministic approval payload containing the evidence digests and persisted state values.
- Keep the result explicitly non-authorizing: no ledger writes, cursor changes, gap clearing, API calls, or order execution.

## Non-goals
- Importing recovery records or advancing watermarks.
- Provisioning trusted keys/sources or authenticating reviewer identity.
- Exposing an HTTP/Worker endpoint or changing Cloudflare resources.
- Making recovery available to scheduled automation.

## Constraints
- Preview only; Demo scope only.
- Fail closed on missing, stale, mismatched, or invalid evidence/state.
- No Production Worker/DNS/D1/Durable Object changes and no paid resources.
- Existing validateHistoryRecoveryEvidence remains the cryptographic evidence validator.
- Configured account scope and trusted key/source policy must be supplied out of band by a trusted caller.

## Approaches
1. Immediate ledger recovery: rejected for this first increment because reviewer identity provisioning and same-database approval consumption are not yet wired; proceeding would risk non-atomic approval and import.
2. Approval preflight only (chosen): add a pure function that verifies the exact evidence-to-gap binding and builds a deterministic approval payload, without writing anything. This creates a testable security boundary while preserving the existing fail-closed state.
3. Worker/DO endpoint first: rejected because the current Worker exposes no public HTTP API and its Durable Object is a snapshot-only ledger; Cloudflare billing/permissions are not yet verified.

## Design
Add prepareHistoryRecoveryApproval to the existing evidence module. It accepts manifest/evidence bytes, independently configured trusted keys/sources, an expected account-scope fingerprint, and the current incremental refresh state. It calls validateHistoryRecoveryEvidence internally, then requires:
- validation mode is Demo and validation is valid;
- manifest account scope equals the configured expected scope;
- manifest stream key equals the persisted state stream key after mapping;
- persisted state is HISTORY_GAP;
- persisted last-successful high-water equals coverage.from_bill_id_exclusive;
- persisted target high-water equals the last-successful high-water;
- evidence upper bound equals the persisted cycle maximum (the highest bill ID scanned in this refresh);
- persisted in-progress cursor is strictly above the last successful high-water and no greater than the cycle maximum; it is not interchangeable with the cycle maximum;
- the refresh-state revision fields (cycle maximum, cycle start, updated timestamp, committed pages, committed rows) are valid and bound into the payload;
- cycle maximum is not older than the gap cursor.

The result contains a stable approvalPayload, evidence metadata, approvalRequired: true, and authorizedForRecovery: false. The payload includes the state revision fields so a later commit can reject stale approval; the recovery transaction must re-read and compare them. In the incremental ledger, the evidence upper bound binds to cycleMaxBillId, while inProgressAfterBillId is the oldest row already traversed and must lie inside the interval. The caller may use the payload with the existing ApprovalGate, but this function does not create or consume a ticket.

## Security boundary
A valid preflight is not authorization. No method in this increment may clear HISTORY_GAP, write rows, alter PnL, or change a watermark. Full recovery remains blocked until authenticated reviewer identity, trusted key/source provisioning, and approval consumption can be committed atomically with ledger writes.

## Acceptance
- Exact matching evidence/state yields a deterministic approval payload.
- Wrong account, stream, environment, state, lower/upper bound, or invalid signature/digest is rejected.
- Repeated calls with identical inputs yield identical payloads.
- No ledger mutation or recovery authorization is performed.

## SQLite transaction boundary (mandatory)

The existing `SqliteApprovalLedger` and `SqliteStrategyLedger` each own a separate `DatabaseSync` connection. Even if configured with the same filename, separate connections do not provide one transaction spanning approval consumption and recovery writes. Therefore the current generic `ApprovalGate.approve()` followed by an importer call is not an acceptable recovery protocol.

Before any recovery write path is implemented:

- Recovery ticket state and append-only recovery approval audit must be available through the same `DatabaseSync` connection that owns the strategy ledger, or through a single dedicated recovery ledger connection that owns all affected tables.
- A recovery-specific commit operation must begin one `BEGIN IMMEDIATE` transaction, re-read the exact `HISTORY_GAP` state/revision, verify the ticket is unused/unexpired and its fingerprint matches the approved evidence+import payload, then consume the ticket, insert typed source rows/events, append immutable recovery attestation, preserve gap audit, and advance only the intended stream watermark before one COMMIT.
- No approval ticket may be consumed in a separate transaction before the recovery commit. No callback may silently open a second SQLite connection or nested transaction.
- Any failed check or injected crash before COMMIT must roll back ticket consumption, rows/events, attestation, state and cursor together. A retry with the same idempotency key must either return the already committed recovery result or fail without partial effects.
- The authenticated reviewer principal must be produced by the server-side OIDC boundary; the transaction method must not accept a client-supplied principal or trust a caller-supplied `approvedBy` outside that boundary.

This is an explicit blocker, not a completed capability. Keep recovery disabled until the shared-connection transaction and its crash/replay/concurrency tests exist and receive independent review.

## Same-database recovery primitives (implemented in Preview branch; not runtime-wired)

Migration `013_demo_history_recovery.sql` adds a recovery-specific ticket ledger, append-only approval audit, and immutable attestation table to the same database initialized by `SqliteStrategyLedger`.

The ledger now exposes three low-level operations:

- `createHistoryRecoveryApprovalTicket`: binds a one-use ticket to a payload fingerprint and the exact persisted `HISTORY_GAP` revision.
- `approveHistoryRecoveryTicket`: records an explicit reviewer subject, reviewer role, confirmation phrase, approval time and idempotency key in that same database.
- `commitApprovedHistoryRecovery`: one `BEGIN IMMEDIATE` transaction rechecks the ticket, reviewer, expiry and exact gap revision; validates interval/order/type constraints; imports typed rows/events idempotently; advances the watermark to the signed cycle maximum; appends the recovery audit and immutable attestation; and consumes the ticket before one COMMIT.

The transaction tests exercise successful recovery, idempotent replay, a late forced attestation-write failure (proving rollback of ticket consumption and watermark changes), stale-state rejection, reviewer mismatch, and expiry. Account-bill recovery compares already-present raw rows byte-semantically and skips exact duplicates rather than rewriting append-only data.

**Security boundary limitation:** these are storage primitives, not an authentication boundary. The `principal` argument is trusted only when supplied by a future server-side route that has independently verified the Google ID token with the pinned authenticator, enforced CSRF/origin/session controls, and required an explicit human confirmation. Do not expose these methods through an HTTP route, Worker binding, scheduled job, or client call until that server-side service is implemented and reviewed. The ledger does not itself verify archive signatures or calculate the payload fingerprint; the trusted recovery service must call the existing evidence validator with operator-provisioned trusted keys/sources and bind the exact manifest/evidence bytes into the fingerprint before ticket creation.

No runtime route or automatic recovery has been enabled by this change.
