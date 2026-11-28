# Security boundary

## Current release boundary
This repository is Preview-only. There is no exchange adapter, no API key, no private account data access, and no order execution. All trading-related logic is local simulation logic only.

## Non-negotiable controls
- Never configure Production OKX credentials in Preview.
- Never request or store withdrawal permission.
- Demo integration, if added later, must fail closed unless Demo credentials and the required simulated-trading header are present and verified.
- Never infer Demo isolation from the API hostname alone.
- Every order proposal requires a fresh risk evaluation and explicit human approval of the exact immutable payload.
- Any payload change invalidates approval.
- No automated approval, no unattended order submission, and no live trading.
- Secrets must be scoped to this repository and Preview environment only.

## Approval Gate status and limitations
The Preview prototype now resolves reviewer identity through an injected `authenticatePrincipal(authContext)` function. Caller-supplied `principal` fields are ignored. The default authenticator rejects all approvals; tests inject a deterministic fake authenticator.

This is still not production authentication:
- The application server must obtain `authContext` from a trusted session boundary and provide a verifier that validates session signature, issuer, audience, expiry, revocation, and required reviewer role.
- Never trust identity claims supplied in a request body or client-side state.
- Tickets and consumed state are held in process memory. Restarting the process loses them, and multiple instances do not share state.
- The in-memory single-use check is not a distributed atomic guarantee.
- There is no durable append-only audit trail.

A separate SQLite ledger prototype now exists under `src/sqlite-approval-ledger.js`, with a migration under `migrations/001_approval_ledger.sql`. It uses `BEGIN IMMEDIATE`, a conditional single-use update, a unique ticket key, expiry and fingerprint checks, idempotent retry handling, and database triggers that reject audit updates/deletes. Tests cover reopening the database, two independent connections, idempotency, expiry, payload changes, and audit immutability.\n\nImportant boundary: `ApprovalGate` can now use the SQLite ledger when the application explicitly injects it; without that injection, the gate retains its in-memory Preview behavior. This repository still has no application server and no hosted database has been provisioned or migrated. SQLite is durable only when its database file is on a genuinely persistent filesystem with suitable backup, access control, and operational monitoring. It is not suitable as-is for ephemeral serverless storage or horizontally scaled hosts without a shared transactional database. The injected identity resolver must authenticate the reviewer before the gate calls the ledger. Before any execution adapter is considered, wire the gate into a real server boundary, validate trusted identity/session claims, test crash recovery and concurrent processes, and verify deployment storage guarantees. Fail closed if the ledger or identity provider is unavailable.

## Release gate
Do not deploy or connect exchange credentials until security review, independent test evidence, explicit human review, and a documented rollback plan are complete. Production remains disabled.
