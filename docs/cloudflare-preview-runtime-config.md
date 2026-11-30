# Cloudflare Preview runtime configuration

Status: configuration-only; **not deployed**.

## Scope

- Worker name: `okx-ai-agent-preview` (the existing isolated scaffold; deployment would update this Preview Worker only).
- Entry point: `src/okx-demo-worker-cloudflare.js`.
- Durable Object binding: `OKX_DEMO_LEDGER`, class `OkxDemoSnapshotLedger`.
- Storage: a new SQLite-backed Durable Object class migration (`v1`).
- No routes, custom domains, `workers.dev` hostname, or Preview URLs are enabled.
- Wrangler explicitly declares an empty Cron list (`triggers.crons: []`) so deployment removes existing Cron Triggers. Cloudflare may take up to 15 minutes to propagate Cron removal; do not assume the scheduled handler is inactive during that propagation window.
- No secrets, environment credentials, or Live endpoints are configured.

## Safety properties

The Worker entry point exposes only a 404 HTTP handler. The scheduled path is Demo-only and read-only, requires all three Demo credentials at runtime, and uses the fixed OKX Demo header. It has no order placement or cancellation API. Missing configuration must fail closed.

## Deployment blockers

Do not deploy this file until all of the following are independently verified:

1. Cloudflare account identity and actual plan are confirmed.
2. Workers and Durable Objects quotas, SQLite storage/operation limits, and any applicable charges are checked against the zero-cost requirement.
3. The Cloudflare Access owner-only policy is verified against a reachable protected hostname before any public URL is enabled.
4. The Worker/DO compatibility test suite passes in the actual Cloudflare runtime.
5. The migration and restart/eviction persistence behavior are tested.
6. A separate explicit release decision approves the exact Preview resource update.

Do not add Cron, secrets, routes, or Preview URLs as part of this configuration-only change. Production remains out of scope.
