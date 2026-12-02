# Google Reviewer OAuth PKCE and Revocable Session — Preview Implementation Contract

Status: implemented on an isolated Preview branch and covered by GitHub Actions. This is not deployed or provisioned in Cloudflare. PR #81 remains Draft and unmerged.
Target: isolated Preview only. This contract does not authorize Demo order submission, Live trading, merge, deployment, or Production changes.

## 1. Current authentication boundary

The browser-facing execution API no longer accepts Google Bearer ID tokens. Browser authentication uses an opaque __Host-okx_reviewer_session cookie, backed by a hashed session record in the dedicated execution Durable Object.

The Google OIDC verifier remains the cryptographic trust boundary for the OAuth callback. The callback passes the nonce stored in the single-use OAuth transaction as expectedNonce; the verifier checks the signed ID-token nonce as well as its existing signature, issuer, audience/authorized-party, temporal, and exact reviewer-subject allowlist checks.

The execution Durable Object independently hashes and resolves the opaque session secret before approving or rejecting an intent. It derives the reviewer subject from the stored session record and rechecks the configured subject allowlist. Caller-supplied reviewer identity, role, and authority are ignored.

## 2. Implemented browser flow

### GET /auth/google/start
- Requires the exact configured HTTPS Preview origin (OKX_DEMO_PREVIEW_ORIGIN).
- Accepts no caller-controlled redirect URI or return URL.
- Generates independent 256-bit Web Crypto state, nonce, PKCE verifier, and S256 challenge.
- Persists a short-lived transaction before redirecting to Google's fixed authorization endpoint.
- Stores only a domain-separated SHA-256 hash of state and a separate hash of the browser transaction-cookie secret. The nonce, PKCE verifier, fixed callback URI, and expiry are stored server-side in the dedicated execution DO.
- Uses a fixed callback URI derived as OKX_DEMO_PREVIEW_ORIGIN + /auth/google/callback.

### GET /auth/google/callback
- Requires exactly one code and one state query parameter and the transaction cookie.
- Atomically consumes the transaction in a synchronous SQLite transaction before any token exchange. Wrong cookie, expiry, duplicate state, and replay fail closed.
- Exchanges the code only at https://oauth2.googleapis.com/token, using the fixed callback URI and stored PKCE verifier. Redirects, non-200 responses, wrong content type, malformed/oversized JSON, timeout, and network errors fail with a fixed redacted error.
- Validates the Google ID token and exact stored nonce. The reviewer subject must be in the server-side allowlist.
- Creates a high-entropy opaque session; only its domain-separated SHA-256 hash is persisted. Session records have a 12-hour absolute lifetime, 30-minute idle lifetime, and revocation timestamp.
- Redirects only to the fixed same-origin application path /.

### POST /auth/logout
- Requires exact Origin and a session-bound double-submit CSRF cookie/header.
- Revokes the server-side session and clears both cookies. Repeated logout is idempotent.

### Protected execution API
- Every request requires a valid opaque session cookie; there is no Bearer fallback.
- Every state-changing POST requires exact Origin and a CSRF header matching both the CSRF cookie and the session-derived expected token.
- The Worker resolves and touches the session. The DO independently resolves it again before approval/rejection, preventing a stale Worker-side principal from bypassing revocation.
- Read-only GETs preserve the existing API behavior but still require a reviewer session.
- No wildcard CORS is enabled.

## 3. Cookie and response policy

The implementation uses the __Host- cookie prefix. Browser rules for this prefix require Secure, Path=/, and no Domain attribute; therefore the cookies are intentionally not scoped to narrower paths.

- Transaction cookie: __Host-okx_oauth_tx; Secure, HttpOnly, SameSite=Lax, Path=/, no Domain, 5-minute Max-Age.
- Reviewer session cookie: __Host-okx_reviewer_session; Secure, HttpOnly, SameSite=Lax, Path=/, no Domain, 12-hour Max-Age. Lax permits the top-level OAuth callback/redirect navigation; state-changing API calls remain protected by exact Origin and CSRF checks.
- CSRF cookie: __Host-okx_reviewer_csrf; Secure, not HttpOnly (the browser client must read it), SameSite=Strict, Path=/, no Domain, 12-hour Max-Age. The value is a domain-separated hash derived from the opaque session secret and is never persisted separately.
- Auth and execution API responses include Cache-Control: no-store, max-age=0, Pragma: no-cache, Referrer-Policy: no-referrer, and X-Content-Type-Options: nosniff. OAuth responses also set a restrictive Content Security Policy.

## 4. Durable Object storage and RPC

The dedicated OKX_DEMO_EXECUTION_LEDGER Durable Object stores the OAuth transactions and reviewer sessions in SQLite. The added narrow RPC methods are:
- createOAuthTransaction
- consumeOAuthTransaction
- createReviewerSession
- resolveReviewerSession
- touchReviewerSession
- revokeReviewerSession

State, transaction-cookie, and session identifiers must be 64-character lowercase hex hashes. Transaction consumption and session mutations use transactionSync so concurrent callback replay has one winner. The DO validates bounded input, maximum transaction/session lifetime, allowlisted reviewer subjects, idle expiry, absolute expiry, and revocation. Storage failures fail closed; no public DO fetch route or bearer-token fallback exists.

## 5. Configuration and secret handling

Preview-only configuration:
- OKX_DEMO_PREVIEW_ORIGIN — exact HTTPS origin used to derive the fixed callback.
- GOOGLE_OAUTH_CLIENT_ID
- GOOGLE_REVIEWER_SUBJECTS — exact immutable Google subject allowlist.

Preview-only secret:
- GOOGLE_OAUTH_CLIENT_SECRET — Cloudflare secret only after the separate Free-tier/cost gate and operator provisioning.

The redirect URI is derived from the configured origin and fixed callback path; there is no arbitrary GOOGLE_OAUTH_REDIRECT_URI input. No secret may appear in Git, Wrangler plaintext vars, issue/PR comments, logs, browser storage, URLs, or test fixtures. Do not request or accept credentials in chat.

## 6. Verification evidence

Exact-head Preview GitHub Actions runs:
- Task 1 SQLite transaction/session primitives: run 46738743360, 547/547 tests.
- Task 2 PKCE and bounded token exchange: run 46739362788, 554/554 tests.
- Task 3 OAuth routes and cookies: run 46740550440, 561/561 tests.
- Task 4 opaque session migration and Worker/DO auth boundary: run 46742837760, 572/572 tests.
- Task 5 integrated race and ambiguous-order behavior: run 46743508878, 574/574 tests.

Task 5 coverage includes:
- Real Worker router + SQLite-backed DO session lookup for Bearer-only, missing/wrong CSRF, wrong Origin, expired/revoked session, and DO lookup failure; all rejected before approval or submit.
- Three repeated simultaneous OAuth callback races against the SQLite DO; exactly one callback consumes the transaction and creates a session.
- Instrumented ambiguous Demo order POST: exactly one POST, durable UNKNOWN, then read-only clOrdId reconciliation/defer; no automatic retry.
- Tests use fake credentials and instrumented fetch only. They do not submit a real exchange order.

## 7. Remaining release gates

- Independent security review is still required. No free independent reviewer has approved this code; self-review is not a substitute.
- Cloudflare Billing Usage remains HTTP 403 because the connection lacks billing:read. Workers and Durable Object namespaces currently list as empty. Reconnect Cloudflare with Billing Read only; do not grant Billing Write or upgrade.
- Verify Free-tier quota and spend controls before creating or deploying any Worker/DO resources.
- Keep PR #81 Draft and unmerged until independent review and cost gates pass.
- Both OKX_DEMO_EXECUTION_ENABLED and OKX_DEMO_ORDER_WRITES_ENABLED remain off in deployed configuration. No Worker/DO has been provisioned or deployed.
- No Demo order writes, Live API, real-money trading, withdrawals, Production Worker/DNS/D1 changes, or automatic retry of ambiguous order POSTs.

Completion of this OAuth/session implementation does not authorize Demo order writes, Live trading, merge, deployment, or Production changes. A separate execution release gate and fresh per-order human approval remain mandatory.