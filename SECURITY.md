# Security boundary

## Current release boundary
This repository is Preview-only. There is no exchange adapter, no API key, no private account data access, and no order execution. All trading-related logic is local simulation logic only.

## Non-negotiable controls
- Never configure Production OKX credentials in Preview.
- Never request or store withdrawal permission.
- Demo integration, if added later, must fail closed unless demo credentials and the required simulated-trading header are present and verified.
- Never infer Demo isolation from the API hostname alone.
- Every order proposal requires a fresh risk evaluation and explicit human approval of the exact immutable payload.
- Any payload change invalidates approval.
- No automated approval, no unattended order submission, and no live trading.
- Secrets must be scoped to this repository and Preview environment only.

## Approval gate limitations
The current gate uses process memory and accepts a principal object supplied by its caller. That is suitable only for unit tests and Preview demonstration; it is not a production authentication or durable replay-prevention mechanism. Before any execution adapter is considered, approval must be tied to a server-authenticated identity and stored in a durable ledger with atomic one-time consumption / idempotency.

## Release gate
Do not deploy or connect exchange credentials until security review, independent test evidence, explicit human review, and a documented rollback plan are complete. Production remains disabled.
