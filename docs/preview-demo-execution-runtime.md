# Preview Demo execution runtime — activation contract

This document records the exact gates for the isolated Preview execution runtime. It is not permission to deploy or enable any flag.

## Worker behavior

- `OKX_DEMO_EXECUTION_ENABLED` gates only `/api/demo/execution/*`. When it is not `true`, those execution routes return 404; only the exact Google OAuth start/callback and logout paths enter an OAuth-only runtime. That mode does not construct an OKX client, proposal coordinator, or order signer.
- `OKX_DEMO_ORDER_WRITES_ENABLED=true` is a separate additional gate for order submission. Keep both execution flags `false` until all activation gates pass. Missing configuration fails closed; no secret or internal error is returned.
- Google reviewer authentication uses OAuth 2.0 Authorization Code + PKCE (S256), nonce validation, an allowlisted OIDC `sub`, and an opaque reviewer session. The Durable Object independently resolves the session and checks the allowlisted subject before consuming approval.
- The order signer is fixed to OKX Demo, fixed order endpoint, isolated margin, allowed SWAP instruments and attached TP/SL. There is no Live, withdrawal, transfer, cancel, or amend capability in the execution client.
- Every proposal and submit/reconcile risk-state refresh first attempts bounded PnL history synchronization and a fresh account equity observation. The Risk Engine rejects incomplete, stale, or history-gap coverage.

## Required isolated Preview configuration

Worker variables:
- `OKX_DEMO_MODE=demo`
- `OKX_DEMO_EXECUTION_ENABLED=false` — keep false until all gates pass; OAuth-only routes remain available independently.
- `OKX_DEMO_ORDER_WRITES_ENABLED=false` — keep false until all gates pass.
- `OKX_DEMO_EXECUTION_SCOPE_ID` — stable non-secret account-scope identifier.
- `OKX_DEMO_PREVIEW_ORIGIN` — exact HTTPS Preview origin used for OAuth redirect validation.
- `GOOGLE_OAUTH_CLIENT_ID`
- `GOOGLE_REVIEWER_SUBJECTS` — comma-separated, independently verified Google OIDC `sub` values.

Cloudflare secrets (never commit or paste into chat):
- `GOOGLE_OAUTH_CLIENT_SECRET`
- `OKX_DEMO_API_KEY`
- `OKX_DEMO_SECRET_KEY`
- `OKX_DEMO_PASSPHRASE`

Bindings:
- `OKX_DEMO_EXECUTION_LEDGER` must bind only the isolated Preview SQLite Durable Object class.
- The same `OKX_DEMO_EXECUTION_SCOPE_ID` and Google reviewer configuration must be present in the Durable Object environment.

## Still required before activation

1. Confirm Cloudflare Workers plan and current billable usage using read-only `billing:read`; prove the deployment remains within the intended free quota.
2. After the cost gate passes, provision/verify the isolated Preview Worker and its dedicated SQLite Durable Object namespace for the execution ledger.
3. Provision a dedicated Google OAuth client for the isolated Preview hostname; configure the exact callback URI, client ID, and client secret; independently verify the intended reviewer `sub`; then test browser OAuth/PKCE while both execution flags remain `false`. OAuth-only mode keeps every `/api/demo/execution/*` route at 404 and constructs no OKX client.
4. Install Preview-only OKX Demo credentials through Cloudflare's secret store. Never use Live credentials.
5. Run read-only account checks and the approved Demo lifecycle E2E: proposal, reviewer approval, a separately authorized single submission, timeout/restart reconciliation, partial fills, TP/SL protection, position and PnL reconciliation, and freeze/recovery.
6. Obtain independent code review and resolve all actionable findings.

Until all six checks pass, keep both execution flags disabled. Do not merge, deploy, or send a Demo order.

## Incremental PnL safety invariants

- The initial import baseline is passed through the normalizer to the Durable Object ledger.
- Completed legacy imports without a baseline are backfilled conservatively from the oldest bill cursor already scanned; replay is idempotent.
- A completed empty initial stream uses the explicit `0` bill-ID sentinel. Incremental refresh scans to the end of history before marking that first non-empty cycle complete.
- Incremental refresh RPC calls are awaited. A completed cycle's freshness timestamp is anchored to its start/head observation, not its final page commit, so over-age scans fail closed.


## Operator recovery for PnL HISTORY_GAP

A `HISTORY_GAP` is a hard stop, not a retry hint. The refresh importer must not silently reset the cursor or infer that history is complete.

1. Keep Demo order writes disabled and reject new proposals while any required stream is in `HISTORY_GAP`.
2. Preserve the Durable Object refresh state and append-only audit rows. Do not delete, rewrite, or advance the last successful high-water mark.
3. Export the affected OKX Demo bill/fill history independently for the exact instrument and stream, covering the recorded target high-water ID through the last committed cursor. Page until the exchange confirms the history boundary; verify descending bill IDs, no missing page/cursor, instrument/currency/type consistency, and event-set completeness.
4. Reconcile the export against the immutable PnL ledger by source reference. Replay only missing events through the idempotent append path; any source-reference collision is a stop condition.
5. Only after the evidence is complete may an operator-authorized recovery procedure establish a new refresh baseline. Until that recovery operation is implemented and independently reviewed, do not clear `HISTORY_GAP` in the live Preview Durable Object.
6. Run a fresh four-stream incremental cycle and confirm Risk Engine metrics are fresh before considering Demo execution again.

This is a manual hold-and-reconcile playbook; it does not claim that automated HISTORY_GAP reset is implemented.
