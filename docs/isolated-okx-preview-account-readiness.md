# Isolated OKX Preview account readiness

## Target isolation

- Cloudflare Account ID: `92cf091bbac8b4879ec65feb30b4715b`
- Cloudflare account label observed through the connected account API: `Manhdungub@gmail.com's Account`
- workers.dev subdomain: `manhdungub`
- Existing Worker `okx-ai-agent-preview` is already present in this account and must not be overwritten.
- Dedicated Worker name reserved for this branch: `okx-ai-agent-preview-sub-diagnostic`
- Expected origin: `https://okx-ai-agent-preview-sub-diagnostic.manhdungub.workers.dev`

## Safety configuration

- `OKX_DEMO_MODE=demo`
- `OKX_DEMO_EXECUTION_ENABLED=false`
- `OKX_DEMO_ORDER_WRITES_ENABLED=false`
- `GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED=false`
- Cron triggers disabled.
- Preview URL aliases disabled.
- No credentials or secret values belong in Wrangler plain-text vars.
- The isolated deployment workflow remains blocked with `if: ${{ false }}`.

## Outstanding account gates (observed 2026-12-07)

1. Billing Profile API returned HTTP 403 (Billing Read scope not granted to the active Cloudflare connection).
2. Billing Usage API returned HTTP 403.
3. Subscription API returned HTTP 403.
4. Account settings reported `enforce_twofactor=false`. Enable and verify 2FA for account security before deployment.
5. Verify that a narrowly scoped Cloudflare API token is available to GitHub Actions, limited to the target account and required Worker/DO operations only, after billing and cost boundaries are understood.

## Release rule

Do not unlock or manually bypass the deployment job until all outstanding gates are independently verified. Do not change the existing `okx-ai-agent-preview` Worker, Production Worker, DNS, D1, secrets, or live trading settings. Do not provision metered resources until the account's billing limits and expected costs are verified.

Run `npm run check:isolated-preview-config` to validate the target account, dedicated Worker name, exact origin, identical Wrangler configs, Demo-only flags, disabled cron, and absence of secrets in plain vars.
