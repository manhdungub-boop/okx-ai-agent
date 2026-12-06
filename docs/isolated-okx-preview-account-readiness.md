# Isolated OKX Preview account readiness

## Target isolation

- Cloudflare Account ID: `92cf091bbac8b4879ec65feb30b4715b`
- Cloudflare account label: `Manhdungub@gmail.com's Account`
- workers.dev subdomain: `manhdungub`
- Existing Worker `okx-ai-agent-preview` is present in this account and must not be overwritten.
- Dedicated Worker name reserved for this branch: `okx-ai-agent-preview-sub-diagnostic`
- Expected origin: `https://okx-ai-agent-preview-sub-diagnostic.manhdungub.workers.dev`

## Safety configuration

- `OKX_DEMO_MODE=demo`
- `OKX_DEMO_EXECUTION_ENABLED=false`
- `OKX_DEMO_ORDER_WRITES_ENABLED=false`
- `GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED=false`
- Cron triggers disabled in the dedicated Wrangler configuration.
- Preview URL aliases disabled.
- No credentials or secret values belong in Wrangler plain-text vars.
- The isolated deployment workflow remains intentionally blocked with `if: ${{ false }}`.

## Account and usage evidence (observed 2026-12-07, after reconnection)

1. Account ID `92cf091bbac8b4879ec65feb30b4715b` is the verified target. The connected user is `manhdungub@gmail.com`. The account member has Super Administrator / All Privileges; do not infer missing account-member role from the API failures below.
2. Cloudflare subscription lookup returned `Teams Free Base`, price `0 USD/month`. Billing Profile API returned HTTP 200.
3. The ChatGPT Cloudflare connection now records these granted OAuth scopes: `billing:read`, `user:read`, `offline_access`, and `account:read`. It does not record Workers metadata or Workers Observability read scopes.
4. After reconnection, Billing Usage still returns HTTP 403, Cloudflare error 10000 `Authentication error`, despite `billing:read` being present. Treat Billing Usage as an unresolved Cloudflare endpoint/account entitlement or authorization issue; reconnecting with the same scope has not resolved it. Subscription lookup is available through the dedicated subscription tool even though the account Subscriptions API has previously returned inconsistent results.
5. Workers Scripts list is not currently readable through this Cloudflare connection. The API response identifies accepted scopes including `workers-scripts.metadata_read` (Workers Metadata Read-Only) and `workers-scripts.read`. The Observability usage-limit endpoint also returns HTTP 403; its API specification lists no token permission, so this requires Cloudflare-side diagnosis rather than assuming a missing named scope.
6. A previous successful read-only Analytics/usage check reported the existing `okx-ai-agent-preview` Worker at 1 request, 0 errors, and 0 subrequests for 2026-12-06 UTC, and the Free-plan Observability limit as normal with a 500,000,000-byte daily event limit. Those observations are historical and do not replace a current usage verification.
7. Existing Worker `okx-ai-agent-preview` is deployed in account 92 and must not be overwritten. Its deployed settings previously showed Demo mode with both execution and order-write flags `false`; its deployed `GOOGLE_REVIEWER_SUBJECTS` contained the unverified placeholder `cloudflare-access-owner`. The source branch intentionally leaves this allowlist empty. The dedicated target `okx-ai-agent-preview-sub-diagnostic` has not been deployed.
8. The account already contains SQLite Durable Object namespaces for the existing OKX Demo snapshot and execution ledgers. Do not create, delete, or migrate namespaces as part of this diagnostic step.
9. A narrowly scoped Cloudflare API token for GitHub Actions, restricted to account 92 and the exact Worker/DO operations, is not yet independently verified.

## Release rule

Do not unlock or manually bypass the deployment job until the billing OAuth scope, account-scoped CI credential, isolated deployment target, and rollback path are independently verified. Do not change the existing `okx-ai-agent-preview` Worker, Production Worker, DNS, D1, secrets, or live trading settings. Do not provision metered resources or enable any paid plan. Keep execution and order writes disabled.

Run `npm run check:isolated-preview-config` to validate the target account, dedicated Worker name, exact origin, identical Wrangler configs, Demo-only flags, disabled cron, and absence of secrets in plain vars.
