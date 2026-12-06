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

## Account and usage evidence (observed 2026-12-07, after latest reconnection)

1. Account ID `92cf091bbac8b4879ec65feb30b4715b` is the verified target. The connected user is `manhdungub@gmail.com`. Keep all operations restricted to this account.
2. The latest ChatGPT Cloudflare OAuth connection records `workers-scripts.metadata_read`, `workers-observability.read`, `user:read`, `offline_access`, and `account:read`. The previously granted `billing:read` scope is absent from this latest connection.
3. Workers Scripts list now succeeds. It confirms the existing Worker `okx-ai-agent-preview` is present in account 92; do not overwrite it. The dedicated Worker `okx-ai-agent-preview-sub-diagnostic` is not present in the returned list and has not been deployed.
4. The Observability usage-limit endpoint now succeeds and reports `plan=free`, `status=normal`, `sample_rate=1`, and a daily limit of 500,000,000 bytes. This confirms the free Observability limit, not total Cloudflare billing usage.
5. Billing Profile and Billing Usage both return HTTP 403 Authentication error because the latest OAuth connection does not include `billing:read`. Subscription price was previously independently confirmed as `Teams Free Base`, `0 USD/month`; this latest check did not re-run that separate subscription lookup.
6. A previous successful Worker Analytics query reported 1 request, 0 errors, and 0 subrequests for `okx-ai-agent-preview` during 2026-12-06 UTC. This is historical request analytics, not a billing statement.
7. Observability usage detail endpoint tested at `/observability/usage?since=-24h` returned HTTP 404; do not use that path as evidence of current event consumption.
8. Existing Worker deployed settings were previously observed as Demo mode with execution and order-write flags `false`. Its deployed `GOOGLE_REVIEWER_SUBJECTS` contained the unverified placeholder `cloudflare-access-owner`; the source branch intentionally leaves this allowlist empty. Do not treat the deployed Worker as the new isolated diagnostic build.
9. Existing SQLite Durable Object namespaces for the OKX Demo snapshot and execution ledgers must not be created, deleted, or migrated as part of this diagnostic step.
10. A narrowly scoped Cloudflare API token for GitHub Actions, restricted to account 92 and exact Worker/DO operations, is not yet independently verified.


## Release rule

Do not unlock or manually bypass the deployment job until the billing OAuth scope, account-scoped CI credential, isolated deployment target, and rollback path are independently verified. Do not change the existing `okx-ai-agent-preview` Worker, Production Worker, DNS, D1, secrets, or live trading settings. Do not provision metered resources or enable any paid plan. Keep execution and order writes disabled.

Run `npm run check:isolated-preview-config` to validate the target account, dedicated Worker name, exact origin, identical Wrangler configs, Demo-only flags, disabled cron, and absence of secrets in plain vars.
