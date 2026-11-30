# Isolated Preview setup: OKX Demo quarterly account-bills archive

This checklist is for the isolated okx-ai-agent Preview environment only. It is not a Production deployment instruction.

## Required Preview configuration

Configure these names in the Preview Worker environment. Never put secret values in Git, source files, CI logs, chat, or this document.

| Name | Type | Requirement |
|---|---|---|
| OKX_DEMO_MODE | Variable | Exact value demo |
| OKX_DEMO_ARCHIVE_DOWNLOAD_HOSTS | Variable | JSON string array of exact, independently verified archive download hostnames; no wildcards, duplicates, or guessed hosts |
| OKX_DEMO_API_KEY | Secret | Dedicated OKX Demo API key |
| OKX_DEMO_SECRET_KEY | Secret | Secret belonging to that Demo key |
| OKX_DEMO_PASSPHRASE | Secret | Passphrase belonging to that Demo key |
| OKX_DEMO_ACCOUNT_BILLS_ARCHIVE | Durable Object binding | Dedicated SQLite-backed binding to class OkxDemoAccountBillsArchiveStore |

The archive Worker client hardcodes the official OKX API host and sends x-simulated-trading: 1. Do not add a configurable Live API base URL.

## Deployment gates

1. Create a separate Preview-only Worker/environment. Do not reuse Production Worker bindings, Durable Object namespaces, databases, DNS, or secrets.
2. Bind OKX_DEMO_ACCOUNT_BILLS_ARCHIVE to a new dedicated SQLite Durable Object namespace using exported class OkxDemoAccountBillsArchiveStore. Apply the platform-required SQLite Durable Object migration in Preview only.
3. Verify the archive download hostname from an actual OKX Demo archive response and independently review it before adding it to the exact-host JSON allowlist. Never use a broad wildcard.
4. Add the three Demo credentials as Preview secrets only. Never use Live credentials. The runtime rejects any missing credential before it accesses the Durable Object namespace.
5. Keep the archive runtime unexposed: this repository exports a runtime factory but does not add a public HTTP route or scheduled trigger. Invocation must be through an authenticated, operator-controlled Preview path with explicit quarter selection and existing daily quota controls.
6. Verify the Preview deployment binding, SQLite migration, secret presence, allowlist, and authenticated invocation using non-production test data before further integration.
7. Keep archive staging separate from the trading/PnL ledger. Staging does not establish complete account history and must not set riskEngineEligible to true.

## Current limitation

The repository does not currently contain a Wrangler deployment manifest or real Preview namespace identifiers. Those values must be created and verified in the Cloudflare account by an authorized operator; they must not be guessed or committed here. This checklist does not deploy, create Cloudflare resources, or authorize Production changes.

## Safety invariants

- Demo mode only; no Live endpoint, order method, transfer, or withdrawal method.
- No secret values committed to the repository.
- Archive URLs are ephemeral and must not be persisted.
- Archive CSV rows are staged in the dedicated archive namespace only.
- complete: false and riskEngineEligible: false remain mandatory.