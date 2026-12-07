# Isolated Production and OKX Demo configuration plan

Status: preparation only. This document is not an activation or deployment instruction.

## Target topology

- Production: a new, separately named Worker and separately provisioned Production resources. It starts in read-only mode. Do not reuse Preview Worker IDs, Durable Object namespaces, API credentials, OAuth secrets, routes, or DNS bindings.
- Demo validation: a separate Demo-only Worker/environment with Demo API host and Demo credentials. It may be prepared to test order lifecycle only after explicit release gates pass. Demo must never fall back to the live OKX API host.
- Legacy test configuration: retain the existing legacy configuration unchanged for regression comparison. Do not repoint it to Production.

## Fail-closed defaults

- Production order execution: disabled.
- Production order writes: disabled.
- Demo order execution: disabled by default.
- Demo order writes: disabled by default.
- Withdrawals and transfers: never enabled.
- No cron/scheduled execution until separately reviewed.
- No Production deployment, DNS/route change, D1 migration, or secret mutation as part of this preparation.

## Environment separation requirements

Use distinct GitHub Environments and Cloudflare resources for `production`, `demo-validation`, and legacy `testing`. Each environment must have its own credentials and resource identifiers. Never copy Preview or Demo secret values into Production.

The Production Worker must have a unique name, unique Durable Object namespaces, explicit Production account ownership, and an explicit route decision. Keep route and custom-domain fields absent until the owner approves a release plan. Do not assume that an account ID or Worker visible to a Preview workflow is the Production target.

## Demo order-lifecycle validation gates

Before any Demo order-write test:
1. Verify the Demo API host and Demo account identity using non-mutating authenticated requests.
2. Verify that the credential is dedicated to the OKX Demo environment, has only the permissions needed for the test, and has no withdrawal or transfer permission. The existing Demo key was previously reported as Read + Trade with no Withdraw/Transfer; keep it confined to Demo and never copy it to Production. Read-only keys are suitable for snapshot tests but cannot validate order submission.
3. Keep the order-write flags false until the exact test, symbol, side, order type, size cap, price bounds, and cleanup plan are reviewed and explicitly approved.
4. Use a separate Demo-only approval gate and an idempotency key. Enforce symbol allowlisting, maximum notional, stale-price rejection, duplicate-submit protection, and a kill switch.
5. The current execution HTTP handler exposes propose/approve/reject/submit/reconcile and explicitly has no cancel route. Implement and review a separately authenticated, same-origin Demo-only cancel operation before claiming full lifecycle coverage. Then test submit, query/reconciliation, cancel, and final state only on Demo. Record evidence without logging credentials or sensitive account data.
6. Revert both Demo write flags to false after the test and verify the final state with read-only checks.

A successful read-only smoke test proves connectivity and account reads only; it does not prove order execution, reconciliation, risk controls, or profitability.

## Production release gates

- Confirm the exact Production Cloudflare account and resource ownership without relying on Preview account metadata.
- Resolve the GitHub–Cloudflare Workers Builds account/Worker mismatch before any deployment integration is enabled.
- Verify Cloudflare billing/usage and cost limits; HTTP 403 means the cost boundary is unverified, not free.
- Complete security review, secret isolation, OAuth callback/origin review, logging redaction, rollback plan, and a minimal scoped smoke test.
- Keep Production order execution and order writes disabled unless a later, separate authorization explicitly approves a narrowly scoped live-trading phase.
- Require human review of the release candidate and deployment plan. This document does not authorize merge or deployment.

## Current evidence and blockers

- The integrated OKX Demo read-only GitHub Actions workflow passed on candidate commit `798645d226aee47372c0c6ba46d4df8bb15c1155`; it does not submit orders.
- The Preview readiness workflow checks Cloudflare account `859ef7c124fc1dd9bdd0e38d70ee10c9` and is scoped to the Preview candidate. It is not a Production configuration.
- The Workers Builds integration has an account/Worker mismatch. Do not create duplicate Workers or redirect Production to work around it.
- Cloudflare billing usage remains unverified because the API read returned HTTP 403.
- Demo order lifecycle has not passed an end-to-end test. Current HTTP handler lacks a cancel route, so full lifecycle coverage requires a reviewed code change.
- This plan creates no Cloudflare resources, does not change secrets, and does not enable order writes.
