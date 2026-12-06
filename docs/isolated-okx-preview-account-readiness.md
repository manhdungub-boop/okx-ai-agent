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

1. Account ID `92cf091bbac8b4879ec65feb30b4715b` is the verified target. The connected Cloudflare identity is `manhdungub@gmail.com`. Keep all operations restricted to this account.
2. The latest ChatGPT Cloudflare OAuth connection records `workers-scripts.metadata_read`, `workers-observability.read`, `billing:read`, `user:read`, `offline_access`, and `account:read`. Billing Read is now present in the recorded grant.
3. Workers Scripts list succeeds. The existing Worker `okx-ai-agent-preview` is present in account 92 and must not be overwritten. The dedicated Worker `okx-ai-agent-preview-sub-diagnostic` is not present and has not been deployed.
4. The Observability usage-limit endpoint succeeds and reports `plan=free`, `status=normal`, `sample_rate=1`, and a daily limit of 500,000,000 bytes. This is the Observability limit, not a complete billing-usage statement.
5. Billing Profile now succeeds with Billing Read. Billing Usage still returns HTTP 403 Authentication error even though the OAuth grant includes `billing:read` and the Cloudflare API specification lists Billing Read for that endpoint. A bounded request for `workersRequests` at daily granularity also returned 403. Reconnecting is not indicated as a fix; account/endpoint authorization behavior remains unresolved.
6. The account subscriptions endpoint succeeds and reports `Teams Free Base`, price `0 USD`, monthly frequency, current period ending `2026-12-24T00:00:00Z`. This confirms the current subscription price, not every possible usage charge.
7. Billing spend-policies endpoint succeeds and returns an empty list. No spend policy is currently configured; do not create or modify one as part of this work without an explicit cost-control design.
8. A previous successful Worker Analytics query reported 1 request, 0 errors, and 0 subrequests for `okx-ai-agent-preview` during 2026-12-06 UTC. This is historical request analytics, not a billing statement.
9. Existing deployed Worker settings were previously observed as Demo mode with execution and order-write flags `false`. Its deployed `GOOGLE_REVIEWER_SUBJECTS` contained the unverified placeholder `cloudflare-access-owner`; the source branch intentionally leaves the Google reviewer subject allowlist empty. Do not treat the deployed Worker as the new isolated diagnostic build.
10. Existing SQLite Durable Object namespaces for the OKX Demo snapshot and execution ledgers must not be created, deleted, or migrated as part of this diagnostic step.
11. A narrowly scoped Cloudflare API token for GitHub Actions, restricted to account 92 and exact Worker/DO operations, is not yet independently verified.

12. The latest read-only inventory returned 16 Worker scripts and 13 Durable Object namespaces in account 92. The dedicated Worker `okx-ai-agent-preview-sub-diagnostic` is absent. Four existing Durable Object namespaces are associated with `okx-ai-agent-preview` (two snapshot-ledger names and two execution-ledger names, including branch-suffixed namespace names). Do not infer that a new migration is safe from this inventory; verify namespace ownership and migration compatibility before any deployment.
13. The GitHub Actions `Preview CI` run for documentation evidence commit `3efecc6bffe5069452ef115886678882b34d4f28` completed successfully as run `47698095732`. Its job executed and passed `npm run check`, `npm run check:ledger`, `npm run check:isolated-preview-config`, and `npm test`. This validates the branch at that commit, but does not deploy or prove runtime behavior.
14. The current working branch is 108 commits ahead and 0 behind `fix/durable-object-history-recovery-v1`; comparison with `main` is divergent (1,201 ahead, 4 behind; 197 changed files). It is not suitable for a blind merge or an unreviewed PR against `main`. Existing PR #97 is a separate, older head branch and is not this working branch.
15. The connected Runzumi workspace is currently `pending`, and its repository record is disabled with readiness reason `billing_inactive`. No Runzumi job was started and no paid runner was enabled. Keep GitHub Actions as the validated CI path while it is functioning.

16. A fresh read-only account-membership request confirms the connected member `manhdungub@gmail.com` is accepted and has the account role `Super Administrator - All Privileges`, including `billing.read=true`. The account-member record is scoped to account `92cf091bbac8b4879ec65feb30b4715b`. Therefore the persistent Billing Usage 403 is not explained by a missing account billing role or missing OAuth `billing:read` grant. Minimal and metric-filtered requests both return HTTP 403 with Cloudflare error code `10000` / `Authentication error`. Do not request a role upgrade or repeat OAuth reconnection; treat this as an unresolved Cloudflare API/connection-path issue and use the verified Free subscription + product usage limits for interim cost guardrails.
17. Current deployment prerequisites are more specific than the earlier checklist: Cloudflare's current Workers authorization documentation states that creating a new Worker requires Workers product-level Admin; deploying an existing Worker requires Editor scoped to that Worker (or product-level Editor). The reserved dedicated diagnostic Worker does not exist yet, so a per-Worker-only Editor token cannot bootstrap it. Do not request broad Workers Admin casually. If a bootstrap credential is required, use a temporary account-92-only Workers Admin token, deploy only the dedicated inert Worker, then revoke it and replace it with an individual-Worker Editor token for later updates. Any token must be stored as a GitHub Actions secret and never exposed in logs.
18. The dedicated Worker has no inherited secrets from `okx-ai-agent-preview`. Its code needs the OKX Demo API key, secret key, and passphrase to perform authenticated read-only account snapshots. A deploy-only pipeline must not silently assume these secrets exist on the new Worker. Before any live Preview smoke test, inject them through a protected secret channel, verify only their presence (never values), and keep all order-write flags false.
19. Free-plan cost guardrails from Cloudflare's current documentation: Workers Free includes 100,000 requests/day and 10 ms CPU/request. SQLite Durable Objects Free includes 100,000 requests/day, 13,000 GB-s/day, 5 million SQL row reads/day, 100,000 row writes/day, and 5 GB stored data total. Exceeding a Free-tier limit causes further operations of that type to fail. Keep the account on Free, avoid all Paid-plan upgrades, and monitor usage because Durable Object stored data and other product limits are separate dimensions.

20. A current read-only Worker settings request succeeds for the existing `okx-ai-agent-preview` Worker. It confirms the deployed Worker still has secret bindings named `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `OKX_DEMO_API_KEY`, `OKX_DEMO_SECRET_KEY`, and `OKX_DEMO_PASSPHRASE` (values are not accessible and were not read). Its plain-text `GOOGLE_REVIEWER_SUBJECTS` and `OKX_DEMO_ACCESS_REVIEWER_SUBJECT` are both still the placeholder `cloudflare-access-owner`. The execution and order-write flags remain `false`; mode remains `demo`. Its two Durable Object bindings point to existing namespace IDs. Do not edit this Worker to fix the new diagnostic deployment.
21. The current OAuth scopes allow reading Worker settings/metadata but do not include any of the scopes accepted by the Worker script upload endpoint. An attempted read of script source was correctly denied; no write request was attempted. The current grant is not sufficient to deploy a new Worker.
22. Cloudflare's current Workers authorization guide states that creating a new Worker requires Workers product-level Admin; deploying an already-created Worker can use Editor scoped to that individual Worker. The lowest-risk bootstrap path is therefore to create the reserved inert diagnostic Worker once with a temporary account-92-only Workers Admin credential, then revoke that bootstrap credential and use an individual-Worker Editor credential for subsequent deployments. A product-wide Admin token must never be stored permanently in GitHub Actions.
23. The GitHub Actions workflow still has an unconditional `if: ${{ false }}` deployment gate. It also expects a GitHub Actions secret named `CLOUDFLARE_API_TOKEN`; the GitHub connector cannot read Actions secret metadata or values, so existence, status, and scope of that secret are not independently verified. The workflow has not been run and must remain blocked until the token is validated through a non-deploying probe.
24. A read-only GitHub Actions run passed all four targeted checks at commit `3efecc6bffe5069452ef115886678882b34d4f28`; this run does not certify later documentation-only commits. A separate combined GitHub commit status reported a CircleCI Pipeline error for an earlier commit. CircleCI is not connected, and plugin discovery found no CircleCI connector. Do not treat the GitHub Actions pass as proof that CircleCI is healthy; GitHub Actions is currently the validated CI path.

25. A read-only GitHub Actions workflow `.github/workflows/preview-credential-readiness.yml` was added on the isolated fix branch. It checks only whether the six expected deployment/OKX Demo/Google OAuth secret names are present, verifies the Cloudflare token's active status, and checks that it can read the Worker inventory for account 92. It prints only present/missing status and fixed diagnostic messages, never secret values. It performs GET requests only and cannot deploy or alter Cloudflare resources. Its first push event has not yet been observed; wait for a workflow run before treating these checks as passed.



## Release rule

Do not unlock or manually bypass the deployment job until the billing OAuth scope, account-scoped CI credential, isolated deployment target, and rollback path are independently verified. Do not change the existing `okx-ai-agent-preview` Worker, Production Worker, DNS, D1, secrets, or live trading settings. Do not provision metered resources or enable any paid plan. Keep execution and order writes disabled.

Run `npm run check:isolated-preview-config` to validate the target account, dedicated Worker name, exact origin, identical Wrangler configs, Demo-only flags, disabled cron, and absence of secrets in plain vars.
