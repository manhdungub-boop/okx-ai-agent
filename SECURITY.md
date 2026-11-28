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

## Preview HTTP server
`src/preview-server.js` is an unexposed server factory, not a deployed service. It requires three trusted dependencies: a durable ledger, `authenticateRequest(req)`, and `getRiskState()`. It rejects unauthenticated callers, checks for the reviewer role, limits request bodies, does not accept identity claims from the JSON body, and uses no permissive CORS policy. It risk-checks proposals when creating tickets and re-runs the risk engine immediately before approval. Approval still requires the exact ticket phrase and idempotency key.

The host's authenticator remains security-critical. Before any use outside isolated tests it must verify session/token signature, issuer, audience, expiry, revocation, reviewer role, and CSRF protection for cookie-based sessions. It must never trust identity fields from request bodies or unsigned client claims. The risk-state provider must return trusted server-side state. Tests use a fake bearer token only; no real identity provider or session integration exists.

## Durable ledger limitations
`src/sqlite-approval-ledger.js` supports transactional single-use consumption, idempotency, expiry and fingerprint checks, and triggers that reject audit updates/deletes. Tests cover reopen persistence, independent database connections, idempotency, expiry, payload changes, and audit immutability.

SQLite is durable only on a genuinely persistent filesystem with suitable backup, access control, and operational monitoring. It is not suitable as-is for ephemeral serverless storage or horizontally scaled hosts without a shared transactional database. Database triggers are not tamper-proof against a database owner or privileged administrator. No hosted database has been provisioned or migrated.

## Release gate
Do not deploy or connect exchange credentials until an actual trusted identity provider, persistent storage, independent security review, crash-recovery and multi-process tests, explicit human review, and a documented rollback plan are complete. Production remains disabled.
