# Preview Runtime Architecture — Decision Record

Status: design only; not deployed.
Branch: `preview/futures-risk-controls-v1`
Scope: OKX Demo, private REST read-only snapshots only.

## Decision

Keep the existing Node.js 22 + `node:sqlite` implementation as the verified reference implementation. Do not deploy it unchanged to Cloudflare Workers or another ephemeral serverless filesystem.

A future isolated Preview runtime may use a dedicated Cloudflare Worker plus one SQLite-backed Durable Object for this single Demo account, subject to a separate implementation review and quota/billing verification. This is a candidate architecture, not an assertion that the account has been provisioned or that free-tier capacity is confirmed.

## Evidence from this repository

- There is no `wrangler.toml`, `wrangler.json`, or `wrangler.jsonc` in this repository at the inspected Preview revision.
- `README.md` states that the HTTP server is a library module only and is not listening, deployed, or Internet-exposed.
- `src/sqlite-strategy-ledger.js` imports `node:sqlite`, `node:fs`, and `node:url`; it applies SQL migrations from local files and expects a persistent filesystem database.
- `src/okx-demo-readonly-account-client.js` uses `node:crypto`, `Buffer`, and Node timers for HMAC-SHA256 request signing and bounded HTTP requests.
- The existing snapshot scheduler is invocation-driven. It has no timer or autonomous background process.
- The existing GitHub Actions workflows run CI and an explicitly invoked Demo read-only smoke test. They do not constitute a persistent runtime or a reliable 24/7 scheduler.

## Candidate Preview topology

```text
Cloudflare Cron Trigger (e.g. every 1 minute)
                 |
                 v
Dedicated OKX Preview Worker
  - no public trading endpoints
  - authenticate administrative/manual routes
  - only invoke the Demo snapshot workflow
                 |
                 v
Dedicated OKX Demo Durable Object (SQLite)
  - immutable snapshot/event tables
  - durable scheduler state / last successful capture
  - overlap guard and idempotency
  - bounded retry/backoff and alarm/cron coordination
                 |
                 v
OKX Demo private REST API
  - GET only
  - x-simulated-trading: 1
  - Demo read-only API key
```

The Worker, Durable Object namespace, bindings, secrets, routes, and schedule must be dedicated to this repository and Preview environment. Do not bind, import, or reuse AI Thực Chiến Workers, D1 databases, Durable Objects, DNS, secrets, or deployment workflows.

## Implementation progress

- `src/okx-demo-webcrypto-signer.js` now signs only the two required Demo snapshot GET paths using Web Crypto HMAC-SHA256 and byte-safe Base64. It requires `mode: demo` and `readOnly: true`.
- `src/okx-demo-worker-account-client.js` now provides Workers-compatible GET-only balance and account-position-risk calls with simulated-trading header, bounded response size, JSON/API validation, redirect rejection, and request timeout.
- Tests compare the Web Crypto signature against Node's HMAC-SHA256 reference vector and verify that write endpoints and unapproved paths are rejected. The Worker client tests verify both GET endpoints and sanitized response validation.
- `src/okx-demo-durable-object-ledger.js` now provides a Durable Object SQLite ledger contract for equity/cash snapshots, append-only triggers, idempotent duplicate handling, collision rejection, bounded reads, and a persisted single-flight lease. Local Node SQLite tests validate the SQL semantics but are not a substitute for Cloudflare runtime tests.
- `src/okx-demo-worker.js` now defines a scheduled-only Worker entry point: no public mutation API, fixed Demo read-only credentials, a 60-second minimum cadence, Durable Object lease, and sanitized status. It is not deployed and does not prove Cron execution or 24/7 availability.

## Implementation progress

- `src/okx-demo-webcrypto-signer.js`: Web Crypto HMAC-SHA256 signer restricted to two Demo snapshot GET paths.
- `src/okx-demo-worker-account-client.js`: Workers-compatible GET-only balance and account-position-risk client with Demo header, timeout, response-size/content-type checks, and sanitized validation errors.
- `src/okx-demo-durable-object-ledger.js`: dedicated Durable Object SQLite snapshot store for Equity and Cash Balance, append-only triggers, exact-duplicate idempotency, ID-collision rejection, bounded reads, and latest-snapshot timestamp lookup. It contains no exchange network client or credentials.
- `test/okx-demo-durable-object-ledger.test.js`: tests append/read, duplicates, collisions, invalid provenance, immutable triggers, and reopening the same SQLite store. The test uses Node SQLite as a local API-compatible test harness; it does not prove execution inside Cloudflare's production runtime.

## Required engineering work before deployment

1. **Runtime integration:** implement a separate Worker entry point and bind a new isolated SQLite Durable Object namespace. Do not modify or reuse any existing AI Thực Chiến resource.
2. **Domain port:** adapt the existing snapshot sync and scheduler to the DO ledger contract without importing Node-only `node:sqlite`, `node:fs`, `Buffer`, or `node:crypto` modules.
3. **Platform validation:** run compatibility tests in a Cloudflare Preview deployment before enabling Cron. Local Node adapter parity alone is not sufficient.
4. **Scheduler:** use a platform scheduler only to invoke a bounded task. Enforce a minimum 60-second cadence, single-flight execution, bounded HTTP timeouts, retry backoff, and a persisted last-success timestamp. A schedule invocation is not a guarantee of exact wall-clock execution.
5. **Secrets:** bind only the Demo API key, Demo secret, and Demo passphrase to the dedicated Preview Worker. Never log credentials, signatures, authorization headers, full request URLs containing sensitive data, or raw private responses.
6. **Access control:** expose no public snapshot mutation route. Any manual status/diagnostic route must be authenticated, rate-limited, and return sanitized data.
7. **Failure behavior:** on stale/future timestamps, malformed data, authentication failure, storage failure, clock skew, or repeated API errors, stop advancing the success checkpoint and raise an attention state. Never fall back to Live endpoints.
8. **Recovery and backup:** verify Durable Object SQLite persistence across eviction/restart, test schema migration and recovery, and document export/backup and restore procedures before relying on it.
9. **Quota/cost gate:** verify the actual account plan, Worker request/CPU limits, Durable Object SQLite storage/operations limits, Cron limits, and any paid-only features. Do not enable a billable resource without confirming it remains within the user's zero-cost constraint.
10. **Release gate:** deploy only to a new isolated Preview Worker after review, tests, and explicit confirmation of the exact new resource names and expected cost. Production resources remain frozen.


## Cloudflare access and change-control rules

1. **Composio is the primary Cloudflare integration path** for this repository. Discover Cloudflare capabilities with Composio first, inspect the full input schema, and execute only the exact discovered tool slugs through the active Composio Cloudflare connection.
2. Before any account-scoped operation, verify the selected Cloudflare account and connection alias. Never infer the account from a default connection when multiple accounts are linked.
3. If a Composio connection reports invalid credentials, forbidden access, or an incomplete authorization, stop Cloudflare operations and reauthorize through the Composio connection flow. Do not silently switch to another connector or a direct API token.
4. Use read-only inventory and official Cloudflare documentation before proposing resource changes. Never create, update, delete, deploy, schedule, or add secrets until the isolated Preview resource names, required permissions, quotas, and zero-cost status are verified.
5. Cloudflare resources for OKX AI Agent must be new and isolated. Never reuse or modify AI Thực Chiến Workers, Durable Objects, D1, DNS, secrets, zones, or production deployments.
6. Keep Production frozen. All implementation, credentials, bindings, Cron schedules, tests, and rollbacks belong to the dedicated Preview environment. No Live OKX API credentials or trading permissions.
7. Record the Composio toolkit, connection alias, account identity (non-secret ID only), exact resources inspected, result, and any authorization error in the Preview change log. Never record tokens, API keys, secret values, signatures, or authorization headers.
8. If Composio cannot verify the account or quota, mark the gate **BLOCKED**; do not claim deployment, 24/7 operation, or zero cost.

## Required test matrix

- HMAC signing parity against known local test vectors; malformed secrets and clock values fail closed.
- Worker/Durable Object adapter parity against the Node SQLite reference for inserts, duplicates, ID collisions, immutable triggers, pagination, and migrations.
- Repeated scheduler invocation, overlap, retry/backoff, delayed/missed invocation, clock skew, restart/eviction, and partial endpoint failure.
- Verify one Demo read-only account and one USDT balance row; reject Live mode and untrusted source provenance.
- Verify no order, amend, cancel, transfer, withdrawal, deposit, conversion, or other write endpoint exists in the runtime's exchange client.
- Verify logs and error responses never contain credentials or raw signed request headers.
- Confirm the existing Node test suite remains green; do not rerun unrelated Production tests.

## Current release decision

**NO DEPLOYMENT.** The current repository has no Worker runtime configuration, and its verified ledger/account client are Node-specific. The correct next step is a separate adapter-and-test implementation on this Preview branch. Do not create or modify Cloudflare resources until the storage/signing adapters and actual zero-cost quota checks are complete.

## Cloudflare Durable Object RPC adapter

The runtime-specific entry point is now separated from the Node-testable scheduler:

- `src/okx-demo-worker-durable-object.js` builds a minimal RPC adapter around the storage ledger. The adapter exposes only the five methods required by the scheduled snapshot flow, and declares each as `async`.
- `src/okx-demo-worker-cloudflare.js` imports Cloudflare's `DurableObject` base class from `cloudflare:workers`, exports the RPC adapter as `OkxDemoSnapshotLedger`, and uses the scheduled-only Worker as its default export.
- The separation keeps the Cloudflare runtime import out of Node's test loader while allowing the RPC adapter's delegation contract to be tested with a fake base class and ledger.
- The Preview CI syntax check includes both runtime adapter files, and the Node test suite exercises the RPC wrapper methods.

Cloudflare documents that Durable Object RPC is available with compatibility date `2024-04-03` or later, that public methods on a class extending `DurableObject` are exposed as RPC methods, and that RPC calls are asynchronous. See the official [Durable Object method invocation guide](https://developers.cloudflare.com/durable-objects/best-practices/create-durable-object-stubs-and-send-requests/).

This is still code-level integration only. No Wrangler configuration, namespace, Worker deployment, Cron Trigger, or secret binding has been created. A Cloudflare Preview runtime test remains mandatory before any deployment.
