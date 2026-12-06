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

## Account and usage evidence (observed 2026-12-07)

1. Account ID `92cf091bbac8b4879ec65feb30b4715b` is the verified target. The connected user has 2FA enabled, while the account-level `enforce_twofactor` setting is `false`; do not change this account-wide policy automatically.
2. The Cloudflare subscription tool returned `Teams Free Base`, price `0 USD/month`, with the current period ending 2026-12-24.
3. The account-level Observability usage-limit endpoint returned `plan=free`, `status=normal`, `sample_rate=1`, and a 500,000,000-byte daily event limit. The event-usage endpoint returned 0 events for the inspected 24-hour interval.
4. Cloudflare GraphQL Analytics returned 1 successful request, 0 errors, and 0 subrequests for `okx-ai-agent-preview` during 2026-12-06 UTC. This is a Worker-specific request metric, not a complete billing statement.
5. The Cloudflare OAuth/MCP connections currently available to this workspace do not include the `billing:read` scope. Billing Profile and Billing Usage API calls therefore return HTTP 403 Authentication error. The direct Subscriptions API call also returns 403 through those connections, although the separate Cloudflare subscription tool succeeds and confirms the Free Base plan. Do not interpret this as a missing account-member role: the connected account member has Billing Read permission; the missing item is the API connection's OAuth scope.
6. Existing Worker `okx-ai-agent-preview` is deployed in account 92. Its latest inspected deployment is dated 2026-12-05 15:05 UTC. It has no Cron schedules. Its deployed settings are Demo mode with both execution and order-write flags `false`. Its deployed `GOOGLE_REVIEWER_SUBJECTS` still contains the unverified placeholder `cloudflare-access-owner`; the source branch intentionally changes this allowlist to empty. Do not treat the deployed Worker as the new isolated diagnostic build.
7. The account already contains SQLite Durable Object namespaces for the existing OKX Demo snapshot and execution ledgers. Do not create, delete, or migrate namespaces as part of this diagnostic step.
8. A narrowly scoped Cloudflare API token for GitHub Actions, restricted to account 92 and the exact Worker/DO operations, is not yet independently verified.

## Release rule

Do not unlock or manually bypass the deployment job until the billing OAuth scope, account-scoped CI credential, isolated deployment target, and rollback path are independently verified. Do not change the existing `okx-ai-agent-preview` Worker, Production Worker, DNS, D1, secrets, or live trading settings. Do not provision metered resources or enable any paid plan. Keep execution and order writes disabled.

Run `npm run check:isolated-preview-config` to validate the target account, dedicated Worker name, exact origin, identical Wrangler configs, Demo-only flags, disabled cron, and absence of secrets in plain vars.
