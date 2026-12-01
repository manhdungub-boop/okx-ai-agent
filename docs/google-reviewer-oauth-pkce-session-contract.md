# Google Reviewer OAuth PKCE and Session — Preview Implementation Contract

Status: design contract only; no OAuth routes or credentials are provisioned by this document.
Target: isolated Preview branch only. This document does not authorize merge, deployment, Demo order submission, or Production changes.

## 1. Current boundary

The existing `createGoogleReviewerAuthenticator` is a Google OIDC ID-token verifier. It validates a Google-signed RS256 token, fixed issuer/JWKS trust anchors, audience/authorized party, temporal claims, and an exact server-side subject allowlist. The Worker authenticates API calls using a Bearer ID token, and the execution Durable Object independently verifies that token when approving or rejecting an intent.

This is not a browser Authorization Code + PKCE flow and does not establish a revocable browser session. Do not label it “Google OAuth login complete”.

## 2. Required architecture

Implement a Preview-only browser login boundary with these server-side stages:

1. `GET /auth/google/start`
   - Accept no caller-controlled redirect URI or arbitrary return URL.
   - Require exact configured Preview origin and fixed callback path.
   - Generate independent cryptographically random state, nonce, and PKCE verifier using Web Crypto.
   - Derive S256 challenge; use Google's fixed authorization endpoint.
   - Persist a short-lived, single-use transaction in the dedicated execution DO, keyed by a hash of state and bound to a separate high-entropy browser transaction cookie.
   - Set transaction cookie Secure, HttpOnly, SameSite=Lax (needed for top-level OAuth callback), Path=/auth/google/callback, short Max-Age; never expose verifier/nonce in URL or client storage.

2. `GET /auth/google/callback`
   - Require exact callback path, expected method, transaction cookie, state and authorization code.
   - Atomically consume transaction exactly once; reject missing, expired, mismatched, or replayed state/cookie.
   - Exchange authorization code server-side at the fixed Google token endpoint using exact client ID, configured secret, exact redirect URI and PKCE verifier. Never log code, verifier, token response, or credentials.
   - Validate ID token signature/issuer/audience/azp/exp/iat/nbf and bind the signed nonce to the stored nonce. Require the exact allowlisted Google subject; never accept roles or reviewer identity from request data.
   - Create an opaque high-entropy reviewer session; store only a cryptographic hash in the dedicated DO with absolute expiry, idle expiry, creation time, and revocation status.
   - Set session cookie Secure, HttpOnly, SameSite=Strict, Path=/api/okx-demo (or the narrowest common protected path), short Max-Age. Clear transaction cookie. Redirect only to a fixed same-origin application path.

3. Protected API routes
   - Resolve session server-side; enforce absolute and idle expiry and revocation.
   - Derive reviewer subject/role from the stored server-side session record only.
   - Keep independent authorization checks in the execution DO. Do not trust caller-supplied reviewer, roles, scope, or authority.
   - Require exact Origin validation and CSRF token/header for every state-changing browser request. Reject cross-origin credentialed requests. No wildcard CORS.
   - Add `Cache-Control: no-store`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer` to auth responses.

4. `POST /auth/logout`
   - Require valid session and CSRF protection.
   - Revoke session server-side and clear cookie with matching Path/SameSite/Secure attributes.
   - Logout must be idempotent.

## 3. Durable Object storage and RPC

- Store OAuth transaction and reviewer session records in the dedicated `OKX_DEMO_EXECUTION_LEDGER` Durable Object only; do not reuse the public snapshot ledger.
- Add narrow, typed RPC methods for create transaction, atomically consume transaction, create session, resolve session, touch session, revoke session, and cleanup expired records.
- Hash state, transaction-cookie secret, and session secret with a domain-separated cryptographic hash before storage; use constant-time comparison where a secret comparison is required.
- Enforce uniqueness, single-use consumption, scope binding, TTL, and maximum record sizes inside the DO, not only in the Worker.
- Never expose a general-purpose DO proxy or public RPC route.

## 4. Configuration and secret handling

Preview-only variables:
- `GOOGLE_OAUTH_CLIENT_ID`
- `GOOGLE_OAUTH_REDIRECT_URI` (must exactly match the registered Preview callback)
- `GOOGLE_REVIEWER_SUBJECTS` (exact immutable subject allowlist)

Preview-only secret:
- `GOOGLE_OAUTH_CLIENT_SECRET` stored only as a Cloudflare secret after code review and Free-tier/cost gate approval.

No secret may appear in Git, Wrangler plaintext vars, issue/PR comments, logs, browser storage, URLs, or test fixtures. Do not request or accept credentials in chat.

## 5. Mandatory tests

Unit tests:
- PKCE S256 known vector and verifier entropy/format.
- State/nonce generation and binding.
- Invalid/missing/expired state; wrong browser transaction cookie; replayed callback.
- Invalid token signature, issuer, audience, azp, expiry, iat, nbf, nonce, and unapproved subject.
- OAuth token endpoint redirect, non-200, malformed JSON, wrong content type, oversized response, and timeout/fetch failure.
- Session fixation, duplicate session, idle/absolute expiry, revoked session, logout idempotency.
- Cookie flags, narrow Path, no-store headers, exact Origin and CSRF checks.

Integrated Worker + actual DO RPC tests:
- Unauthenticated, wrong-origin, missing CSRF, wrong audience, wrong nonce, non-allowlisted reviewer all fail closed.
- Two simultaneous callbacks for one state: exactly one succeeds.
- Session revocation/expiry blocks approval.
- Approved reviewer can approve only the exact scoped intent.
- Authentication/authorization failures produce zero exchange order POSTs.
- Ambiguous submission outcomes never trigger a second POST; reconcile is read-only and records the observed outcome.

## 6. Release gates

- Both `OKX_DEMO_EXECUTION_ENABLED` and `OKX_DEMO_ORDER_WRITES_ENABLED` remain disabled by default and off during auth testing.
- Keep PR Draft and unmerged until focused tests, full relevant test suite, exact-head CI, and independent security review pass.
- Verify Cloudflare Workers Free plan, quotas, and spending controls before creating any resources. Require `billing:read` only; never grant Billing Write or upgrade.
- Deploy only isolated Preview after explicit operator approval and after the OAuth client/callback/allowlisted reviewer identity are owner-provisioned.
- First runtime check is read-only Demo account verification. No Demo order without all gates and fresh per-order human approval, plus TP/SL and position reconciliation evidence.
- No Live API, real-money trading, withdrawal, Production Worker/DNS/D1 changes, or automatic retry of ambiguous order POSTs.

## 7. Implementation order

1. Add DO schema/RPC and atomic transaction/session primitives with unit tests.
2. Add PKCE start/callback/logout routes with strict response and cookie policy.
3. Extend the OIDC verifier to require the transaction nonce without weakening current claim validation.
4. Replace bearer ID-token browser handling with opaque session cookies while retaining DO-side independent authorization.
5. Add integrated Worker/DO E2E suite and verify zero exchange POSTs on every auth failure.
6. Run focused tests, full relevant tests, exact-head CI, independent review; keep execution flags off.
7. Only then revisit Preview resource provisioning and read-only runtime verification.

No implementation is complete merely because this design contract exists.
