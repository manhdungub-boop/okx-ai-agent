# OKX AI Agent — isolated project

This is a standalone private repository and is unrelated to AI Thực Chiến. Do not share repositories, Workers, databases, DNS, secrets, deployment lifecycles, or infrastructure between them.

## Current Preview scope
- Deterministic Risk Engine for simulated order proposals.
- Human Approval Gate with canonical payload fingerprint, exact confirmation phrase, expiry, and trusted identity resolver.
- Optional SQLite approval ledger with transactional single-use consumption, idempotency keys, and append-only audit triggers.
- Preview-only HTTP server factory in `src/preview-server.js`. It requires an injected durable ledger, a trusted request authenticator, and a trusted risk-state provider. It re-evaluates risk at ticket creation and immediately before approval.
- Fail-closed OIDC/JWT Bearer verifier in `src/oidc-authenticator.js`: RS256 only, pinned issuer and audience, signature verification against an injected trusted JWKS provider, expiry/time checks, and reviewer-role enforcement.
- GitHub Actions checks on Preview branches and pull requests.

The HTTP server is a library module only. It is not listening, deployed, or exposed to the Internet by this repository. A host application must explicitly instantiate it and call `listen()`.

## Initial simulation guardrails
- Simulated equity ceiling: 50 USDT
- Maximum modeled loss per proposal: 0.25 USDT
- Daily / weekly realized-loss stops: 0.50 / 1.00 USDT
- Strategy drawdown stop: 2.50 USDT
- Maximum concurrent positions: 2
- Per-position notional cap: 25 USDT
- Aggregate exposure cap: 50 USDT
- Spot BTC-USDT and ETH-USDT only; Buy / Limit only
- Minimum gross reward-to-risk: 1.5
- Market data freshness: 30 seconds

These are initial engineering assumptions for simulation, not financial advice, exchange fee estimates, or a promise of returns.

## Run checks
Requires Node.js 22 or newer:
```sh
npm run check
npm test
```

## Authentication contract
The host must inject `authenticateRequest(req)`. For OIDC Bearer tokens, use `createOidcBearerAuthenticator` with an explicitly configured issuer, audience, and a trusted `getJwks()` provider. The JWKS provider must use the configured issuer's trusted HTTPS JWKS endpoint, bounded caching, and key-rotation handling. Never derive a discovery/JWKS URL from JWT headers; `jku` and `x5u` are rejected. The verifier accepts RS256 only and requires a matching signing key, valid signature, issuer, audience, subject, issued-at, expiry, optional not-before, and reviewer role. Provider-specific role claim mapping must be configured explicitly.

The authenticator does not implement OIDC discovery or network fetching itself. The host remains responsible for trusted JWKS retrieval/cache policy, token revocation/introspection requirements, and CSRF protection where cookie sessions are used. The included tests generate local ephemeral RSA keys and use a synthetic issuer; they do not connect to a real identity provider. The HTTP server's current integration tests still use a fake test-only bearer token.

The host must inject `getRiskState()` from trusted simulated state, not from client input. The server refuses to start without a durable ledger, authenticator, and risk-state provider. SQLite must reside on persistent storage with backups and restrictive filesystem permissions; it is not suitable as-is for ephemeral serverless filesystems or multi-host deployments.

## Explicitly not implemented
No real identity-provider configuration, OIDC discovery/network JWKS client, OKX API credentials, private account access, order placement/cancellation, trading adapter, Production deployment, or live trading. No withdrawal permission is to be granted. This HTTP server does not submit orders. Production remains disabled.
