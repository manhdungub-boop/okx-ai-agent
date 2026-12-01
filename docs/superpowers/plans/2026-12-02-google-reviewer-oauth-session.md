# Google Reviewer OAuth PKCE and Revocable Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Replace browser-facing bearer Google ID-token approval with a Preview-only Authorization Code + PKCE login and opaque, revocable reviewer sessions backed by the isolated execution Durable Object.

**Architecture:** Keep the Google OIDC verifier as the cryptographic trust boundary, adding mandatory transaction nonce binding for the OAuth callback. Add narrow atomic transaction/session RPCs to the existing execution DO; the Worker owns fixed OAuth start/callback/logout routes and cookie/CSRF/origin policy. The execution DO independently resolves the opaque session and derives the allowlisted reviewer identity; no client-supplied role or reviewer is trusted.

**Tech Stack:** Node.js >=22, JavaScript ES modules, Web Crypto, Cloudflare Workers, Durable Objects, node:test, existing GitHub Actions checks.

**Spec:** `docs/google-reviewer-oauth-pkce-session-contract.md`

## Global Constraints

- Preview branch only; never change Production Worker, DNS, D1, or serving configuration.
- Keep PRs Draft and unmerged until focused tests, relevant suite, exact-head CI, and independent security review pass.
- `OKX_DEMO_EXECUTION_ENABLED` and `OKX_DEMO_ORDER_WRITES_ENABLED` remain disabled throughout auth implementation and testing.
- No Live API, real-money trading, withdrawal, or order submission during this plan.
- Use only Web Crypto and existing project dependencies; do not add paid services or paid dependencies.
- Do not store raw OAuth state, transaction-cookie secret, or session secret; persist only domain-separated hashes.
- Never log authorization codes, PKCE verifier, ID/access tokens, client secret, signed exchange requests, or exchange payloads.
- Require exact configured Preview origin, fixed callback URI, fixed same-origin return path, and exact server-side Google subject allowlist.
- Cloudflare Billing Read (`billing:read`) and verified Free-tier/quota/spend controls are prerequisites to creating or deploying Cloudflare resources; never request Billing Write or upgrade.
- Any ambiguous exchange order POST must never be retried automatically; this plan does not enable order writes.

## Review Focus

- Concurrent callbacks for the same state must result in exactly one successful transaction consumption.
- Cookie path/domain/SameSite mismatch must not accidentally broaden session scope or prevent callback cookie delivery.
- OAuth token endpoint redirects, oversized bodies, malformed JSON, non-JSON responses, and timeouts must fail closed without leaking secrets.
- Session idle refresh must never extend the absolute expiry; revocation and expiry must block all approval/rejection operations.
- Durable Object storage failures or RPC timeouts must fail closed and must not fall back to the legacy bearer-token path.

---

### Task 1: Atomic OAuth transaction and session primitives in the execution DO

**Status:** Complete on Preview; exact-head CI run `46738743360` passed all 547 tests.

**Files:**
- Modify: `src/okx-demo-execution-durable-object.js`
- Create: `test/okx-demo-reviewer-session-store.test.js`
- Modify: `test/okx-demo-execution-durable-object.test.js` (if present; otherwise add focused tests in the new test file)

**Interfaces:**
- Produce internal RPC methods: `createOAuthTransaction(input)`, `consumeOAuthTransaction(input)`, `createReviewerSession(input)`, `resolveReviewerSession(input)`, `touchReviewerSession(input)`, `revokeReviewerSession(input)`.
- Transaction input binds hashed state, hashed transaction-cookie secret, nonce, PKCE verifier, fixed redirect URI, and expiry.
- Session record binds hashed session secret, Google subject, creation time, absolute expiry, idle expiry, and revocation state.
- Raw state/cookie/session values are never persisted.

- [x] Write tests for one-time transaction consumption, expiry, wrong cookie binding, duplicate state, concurrent consume, session resolution, idle/absolute expiry, revocation, and DO storage failure.
- [x] Run focused test file and verify expected failures before implementation.
- [x] Implement typed, bounded RPC and atomic storage operations using the DO's existing storage transaction/serialization guarantees; no public fetch route.
- [x] Run focused tests and existing DO tests.
- [x] Run `npm run check:ledger`.

### Task 2: PKCE primitives and bounded OAuth token exchange

**Status:** Complete on Preview head `67d86c816e6d6ed4e8af362e4999df1e8924c422`; exact-head CI run `46739196103` passed all 554 tests.

**Files:**
- Create: `src/google-reviewer-oauth-pkce.js`
- Create: `test/google-reviewer-oauth-pkce.test.js`

**Interfaces:**
- `createPkceTransaction({ cryptoProvider })` returns cryptographically random state, nonce, verifier, and S256 challenge.
- `exchangeGoogleAuthorizationCode({ code, verifier, redirectUri, clientId, clientSecret, fetchImpl, timeoutMs })` posts only to the fixed Google token endpoint and returns a bounded parsed token response or a fixed error code.

- [x] Test PKCE S256 RFC vector, verifier/state/nonce entropy and format, and no weak-random fallback.
- [x] Test token endpoint redirect rejection, non-200, wrong content type, malformed/oversized JSON, timeout, and fetch failure.
- [x] Verify RED, implement minimal primitives, verify GREEN.
- [x] Confirm no secret or code appears in thrown errors or logs.

### Task 3: OAuth start, callback, logout, and response policy

**Status:** Complete on Preview; exact-head CI run `46740550440` passed 561/561 tests. Concurrent callback replay is additionally covered by real SQLite Durable Object integration in run `46743260699`.

**Files:**
- Create: `src/google-reviewer-oauth-handler.js`
- Modify: `src/okx-demo-worker.js`
- Create: `test/google-reviewer-oauth-handler.test.js`

**Interfaces:**
- `createGoogleReviewerOAuthHandler({ env, executionLedger, fetchImpl, cryptoProvider, clock })` handles only `GET /auth/google/start`, `GET /auth/google/callback`, and `POST /auth/logout`; unknown auth paths are not captured.
- Start accepts no arbitrary redirect URI or return URL, stores a short-lived transaction, and redirects only to Google's fixed authorization endpoint.
- Callback atomically consumes the transaction before code exchange, validates the ID token with the transaction nonce, and creates a server-side session.
- Logout requires valid session + CSRF, revokes it, and clears the cookie idempotently.

- [x] Test fixed origin/callback, state and transaction-cookie binding, callback replay, nonce mismatch, unapproved subject, fixed return path, cookie flags/path, no-store/referrer policy, logout idempotency, and error redaction.
- [x] Verify RED, implement handler and Worker routing, verify GREEN.
- [x] Keep all auth responses no-store and fail closed on missing bindings/configuration.

### Task 4: Replace bearer browser auth with opaque session auth

**Status:** Complete on Preview; exact-head CI run `46742837760` at `1bd43463cf64a2131056060f0eb596ece08c6d8f` passed 572/572 tests.

**Files:**
- Modify: `src/okx-demo-execution-http-handler.js`
- Modify: `src/okx-demo-execution-runtime.js`
- Modify: `src/okx-demo-execution-durable-object.js`
- Create or modify: focused HTTP handler/runtime/DO tests.

**Interfaces:**
- Browser requests authenticate via the opaque session cookie; state-changing requests require exact Origin and CSRF token/header.
- DO approval/rejection RPC receives a session secret only over internal DO RPC, resolves it independently, and derives subject/role from stored session state.
- No browser approval route accepts a Bearer ID token after migration; do not silently fall back to the legacy bearer path.

- [x] Test missing/invalid/revoked/expired session, wrong Origin, missing/wrong CSRF, forged reviewer/role, and storage/RPC errors.
- [x] Verify every rejected auth/authorization case stops before approval, submit, or exchange order calls.
- [x] Implement migration and verify RED→GREEN; preserve unrelated read-only GET behavior only where explicitly specified.
- [x] Run all focused HTTP/runtime/DO tests.

### Task 5: Integrated Worker + actual Durable Object security tests

**Status:** Complete on Preview. Latest PR head `4cb513efab96c60197122a01a4e6976028b0f0b2`; PR description records exact-head CI run `46744892780` passing `npm run check`, `npm run check:ledger`, and 574/574 tests. Integrated tests cover real Worker–DO auth boundary, three repeated concurrent OAuth callback races against SQLite DO, and an instrumented ambiguous order POST followed by read-only reconciliation with exactly one POST.

**Files:**
- Create: `test/okx-demo-reviewer-oauth.integration.test.js`
- Modify: test harness and existing Worker/DO integration tests as required.

**Interfaces:**
- Exercise the real Worker router and DO RPC boundary with deterministic test crypto and an instrumented exchange client.
- Test helper exposes exchange POST count and can simulate timeout/ambiguous submission outcomes without network access.

- [x] Test simultaneous callbacks (exactly one success), wrong nonce, wrong subject, wrong origin, missing CSRF, revoked/expired session, and DO failure.
- [x] Assert zero exchange order POSTs for every authentication/authorization failure.
- [x] Assert ambiguous order POST outcome is reconciled read-only and never retried (without enabling real order writes).
- [x] Run integration test repeatedly to detect race conditions (three concurrent callback race iterations).

### Task 6: Verification and release-gate evidence

**Status:** Latest recorded verification passed on Preview head `4cb513efab96c60197122a01a4e6976028b0f0b2` (CI run `46744892780`: `npm run check`, `npm run check:ledger`, and 574/574 tests). Independent security review and Cloudflare billing/quota gates remain open; this prevents release.

**Files:**
- Modify: `package.json` only if new syntax checks are needed.
- Update: `docs/google-reviewer-oauth-pkce-session-contract.md` with implementation status and any deliberate deviations.
- Update: Issue #65 with evidence.

- [x] Run `npm run check`, `npm run check:ledger`, and `npm test`; latest recorded exact-head run `46744892780` passed all three, 574/574 tests.
- [x] Verify exact-head GitHub Actions CI for this Preview branch/PR (`46744892780`, exact head `4cb513efab96c60197122a01a4e6976028b0f0b2`).
- [ ] Request an independent security review; if no free reviewer is available, leave the gate open rather than substituting self-review.
- [x] Reconfirm both execution flags remain off in deployed configuration and no real exchange order POST occurred; order-path tests use an instrumented fake fetch only.
- [ ] Keep the PR Draft/unmerged. Do not provision or deploy Cloudflare resources until Billing Read and Free-tier/spend gates are verified.

## Completion contract

This plan is complete only when all six tasks have RED→GREEN evidence, the full relevant test suite and exact-head CI pass, integrated Worker–DO tests prove zero exchange order POSTs on auth failures, and an independent security review has no unresolved Critical/Important findings. Completion does not authorize Demo order writes, Live trading, merge, deployment, or Production changes.
