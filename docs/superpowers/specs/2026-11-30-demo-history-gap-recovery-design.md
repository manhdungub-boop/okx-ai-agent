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