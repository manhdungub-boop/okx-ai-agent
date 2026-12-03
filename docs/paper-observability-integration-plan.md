# Paper Observability Integration Plan

Status: design only; no credentials configured and no external writes enabled.

## Scope and safety boundaries

- Target branch: `feature/spot-signal-paper-telegram-v1` only.
- No changes to `main`, Production Workers, DNS, D1, public site configuration, or OKX execution settings.
- Paper-only: no private OKX trading endpoint, no order placement, no withdrawals/transfers, no live mode.
- Use GitHub-hosted free allowances and existing Google Sheets / Telegram connections only. Do not call paid market-data APIs.
- Do not add credentials, tokens, chat IDs, OAuth refresh tokens, or service-account JSON to the repository.

## Current verified state

- Existing workflows generate reports and upload GitHub Actions artifacts.
- Existing workflow triggers are push and/or workflow_dispatch; this branch is not the default branch, so a scheduled workflow here must not be treated as a reliable 24/7 scheduler.
- Google Sheets journal exists with tabs:
  - `Trang tính1`: trade-event columns; currently header-only.
  - `Research snapshots`: research-result columns; already contains historical research rows.
- Telegram bot identity is verified, but the receiving chat is not verified for the project owner. No outbound test message has been sent.

## Proposed data flow

1. A Paper workflow completes its existing analysis and emits a versioned JSON summary artifact.
2. A separate, manually dispatched exporter reads only that artifact. It must never call exchange order endpoints.
3. The exporter validates the schema, enforces `paper_only=true`, rejects any record marked live/demo execution, and normalizes timestamps to UTC.
4. Each research row receives a deterministic `event_id` derived from source workflow run ID, record type, instrument, and strategy.
5. Before appending, the exporter checks existing IDs in a dedicated ledger column or a separate ledger tab. It must serialize concurrent runs and skip IDs already recorded. Plain Sheets append alone is not idempotent.
6. Telegram sends only a concise summary after the Sheets write succeeds and only after the owner chat is explicitly verified.
7. Export failures must fail visibly and preserve the source artifact; they must not silently mark the run successful.

## Credential and permission requirements

- Prefer a dedicated Google service account with access only to this spreadsheet, or OAuth credentials stored as GitHub Actions secrets if the existing Google integration supports that safely.
- Minimum Sheets permission: edit this one spreadsheet only. No broad Drive access.
- Telegram secret must be a bot token stored in GitHub Actions secrets; recipient chat ID must be verified by an explicit owner challenge. Never print either value in logs.
- Use GitHub Actions permissions least-privilege; default to read-only repository permissions and grant only the minimum required for artifact handling.
- Do not configure secrets until the owner confirms the exact destination and credential scope.

## Required tests before enabling export

- Valid Paper JSON is accepted and produces the expected row mapping.
- Missing required fields, malformed JSON, non-UTC timestamps, and `paper_only != true` are rejected.
- Duplicate `event_id` is skipped on retry.
- Concurrent workflow runs cannot append duplicate rows.
- Sheets permission failure produces a clear failed workflow without leaking credentials.
- Telegram is skipped if chat verification is absent; Telegram failure does not erase or duplicate a successful Sheets write.
- No test may call OKX private trading endpoints or place orders.

## Rollout gates

1. Unit tests pass using fixture data only.
2. Manual dry-run prints the intended row count and destination tab without external writes.
3. Owner verifies the Telegram chat and grants narrowly scoped Sheets credentials.
4. One explicit, owner-approved test write is performed to a clearly marked test row/tab.
5. Re-run the same artifact and prove deduplication.
6. Only then consider enabling routine Paper reporting. Do not move this workflow to the default branch as a shortcut around the Production freeze.

## Current blockers

- Owner Telegram chat challenge has not been received; existing updates show only `/start` and a greeting from an unverified chat.
- No GitHub Actions secret for a spreadsheet-scoped writer has been configured or verified.
- No idempotency ledger column/tab exists yet; current Sheets schema should not be silently changed.
- No reliable scheduled execution is enabled on this non-default branch.

Decision: design is ready for implementation planning, but automated external writes remain disabled until the above blockers are cleared.
