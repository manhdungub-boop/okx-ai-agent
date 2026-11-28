# OKX AI Agent — isolated project

This is a standalone private repository and is unrelated to AI Thực Chiến. Do not share repositories, Workers, databases, DNS, secrets, deployment lifecycles, or infrastructure between them.

## Current Preview scope
- Deterministic Risk Engine for simulated order proposals.
- Human Approval Gate with canonical payload fingerprint, exact confirmation phrase, expiry, and trusted identity resolver.
- Optional SQLite approval ledger with transactional single-use consumption, idempotency keys, and append-only audit triggers.
- Preview-only HTTP server factory in `src/preview-server.js`. It requires an injected durable ledger, a trusted request authenticator, and a trusted risk-state provider. It re-evaluates risk at ticket creation and immediately before approval.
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
The host must inject `authenticateRequest(req)`. It must validate the actual server-side session/token cryptographically, including issuer, audience, expiry, revocation, reviewer role, and CSRF protection where cookie sessions are used. It must not trust request-body identity fields or unsigned client claims. The Preview server only passes the returned trusted principal to its private Approval Gate instance. The included HTTP tests use a fake test-only bearer token; it is not a real identity provider.

The host must inject `getRiskState()` from trusted simulated state, not from client input. The server refuses to start without a durable ledger, authenticator, and risk-state provider. SQLite must reside on persistent storage with backups and restrictive filesystem permissions; it is not suitable as-is for ephemeral serverless filesystems or multi-host deployments.

## Explicitly not implemented
No OKX API credentials, private account access, order placement/cancellation, trading adapter, Production deployment, or live trading. No withdrawal permission is to be granted. This HTTP server does not submit orders. Production remains disabled.
