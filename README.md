# OKX AI Agent — isolated project

This is a standalone private repository and is unrelated to AI Thực Chiến. Do not share repositories, Workers, databases, DNS, secrets, deployment lifecycles, or infrastructure between them.

## Current scope
- Deterministic Risk Engine for simulated order proposals.
- Human Approval Gate prototype with canonical payload fingerprint, trusted server-side identity resolver interface, exact confirmation phrase, and expiry.\n- Optional SQLite approval-ledger integration with transactional single-use consumption, idempotency keys, and append-only audit triggers. The gate remains in-memory unless an application explicitly injects a configured ledger.
- GitHub Actions checks on Preview branches and pull requests.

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

## Explicitly not implemented
No OKX API credentials, private account access, order placement/cancellation, trading adapter, production deployment, or live trading. No withdrawal permission is to be granted.

The current approval gate is an in-memory Preview prototype. It calls an injected server-side identity resolver (the default rejects all approvals), but does not itself authenticate a human. Caller-supplied principal fields are ignored. Ticket state is not durable or shared across instances. A trusted server-side identity provider and durable atomic approval ledger with an append-only audit trail are mandatory before any future execution capability can even be considered.
