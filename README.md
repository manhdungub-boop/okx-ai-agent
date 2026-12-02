# OKX AI Agent — isolated project

This is a standalone private repository and is unrelated to AI Thực Chiến. Do not share repositories, Workers, databases, DNS, secrets, deployment lifecycles, or infrastructure between them.

## Current Preview scope
- Deterministic Risk Engine for simulated order proposals.
- Human Approval Gate with canonical payload fingerprint, exact confirmation phrase, expiry, and trusted identity resolver.
- Optional SQLite approval ledger with transactional single-use consumption, idempotency keys, and append-only audit triggers.
- Preview-only HTTP server factory in `src/preview-server.js`. It requires an injected durable ledger, a trusted request authenticator, and a trusted risk-state provider. It re-evaluates risk at ticket creation and immediately before approval.
- Fail-closed OIDC/JWT Bearer verifier in `src/oidc-authenticator.js`: RS256 only, pinned issuer and audience, signature verification against an injected trusted JWKS provider, expiry/time checks, and reviewer-role enforcement.
- GitHub Actions checks on Preview branches and pull requests.

The HTTP server is a library module only. It is not listening, deployed, or exposed to the Internet by this repository. A host application must explicitly instantiate it and call `listen()`.

## Initial simulation guardrails
- Simulated equity ceiling: 50 USDT
- Maximum modeled loss per proposal: 0.25 USDT
- Daily / weekly realized-loss stops: 0.50 / 1.00 USDT
- Strategy drawdown stop: 2.50 USDT
- Maximum concurrent positions: 2
- Per-position notional cap: 25 USDT
- Aggregate exposure cap: 50 USDT
- Spot BTC-USDT and ETH-USDT only; Buy / Limit only
- Minimum gross reward-to-risk: 1.5
- Market data freshness: 30 seconds

These are initial engineering assumptions for simulation, not financial advice, exchange fee estimates, or a promise of returns.

## Run checks
Requires Node.js 22 or newer:
```sh
npm run check
npm test
```

## Authentication contract
The host must inject `authenticateRequest(req)`. For OIDC Bearer tokens, compose `createPinnedJwksProvider` from `src/jwks-provider.js` with `createOidcBearerAuthenticator` from `src/oidc-authenticator.js`:

```js
const jwks = createPinnedJwksProvider({
  issuer: process.env.OIDC_ISSUER,
  jwksUri: process.env.OIDC_JWKS_URI
});
const authenticateRequest = createOidcBearerAuthenticator({
  issuer: process.env.OIDC_ISSUER,
  audience: process.env.OIDC_AUDIENCE,
  getJwks: jwks.getJwks,
  roleClaim: "roles",
  reviewerRole: "reviewer"
});
```

The host must set the exact issuer, audience, and HTTPS JWKS URL from its identity-provider configuration. The provider pins that URL, refuses redirects, limits response size, key count, and fetch time, caches with a bounded TTL, and performs a cooldown-limited refresh when an unknown `kid` is encountered. It accepts RSA signing keys usable for RS256 only. Never derive a discovery/JWKS URL from JWT headers; `jku` and `x5u` are rejected. The verifier requires a matching signing key, valid signature, issuer, audience, subject, issued-at, expiry, optional not-before, and reviewer role. Provider-specific role claim mapping must be configured explicitly.

OIDC discovery is intentionally not implemented: the host must obtain and review the exact JWKS endpoint from its trusted IdP configuration. The host remains responsible for token revocation/introspection requirements and CSRF protection where cookie sessions are used. The included tests generate local ephemeral RSA keys and use mocked JWKS responses; they do not connect to a real identity provider. The HTTP server's current integration tests still use a fake test-only bearer token.

The host must inject `getRiskState()` from trusted simulated state, not from client input. The server refuses to start without a durable ledger, authenticator, and risk-state provider. SQLite must reside on persistent storage with backups and restrictive filesystem permissions; it is not suitable as-is for ephemeral serverless filesystems or multi-host deployments.

## Futures Preview guardrails (isolated, simulated only)
- Separate evaluator: `src/futures-risk-engine.js`; the existing Spot evaluator remains unchanged.
- USDT-margined linear contract assumptions only; allowlisted instruments: BTC-USDT-SWAP and ETH-USDT-SWAP.
- Isolated margin only; cross margin is rejected.
- Maximum leverage: 2x; Limit proposals only.
- Simulated equity ceiling: 50 USDT; per-position notional cap: 25 USDT; aggregate exposure cap: 50 USDT.
- Modeled stop loss includes configurable round-trip fee and funding reserves; default reserve rates are conservative engineering placeholders, not live exchange fee/funding data.
- Protective stop must remain beyond the supplied liquidation price by at least 2% of entry price. The liquidation price must come from a trusted simulated position/risk source; client-supplied values must never be trusted.
- The evaluator does not calculate OKX's authoritative liquidation price, submit orders, read private account data, or connect to OKX. It can be injected into the Preview HTTP Approval Gate through the `evaluateRisk` dependency; the gate runs it both when creating a ticket and immediately before approval.
- Futures tests are isolated and do not enable execution. Live trading remains out of scope.

Example Preview wiring for Futures (the host must supply a trusted simulated risk-state provider):
```js
import { createPreviewServer } from "./src/preview-server.js";
import { evaluateFuturesProposal, DEFAULT_FUTURES_POLICY } from "./src/futures-risk-engine.js";

const app = createPreviewServer({
  ledger,
  authenticateRequest,
  getRiskState,
  policy: DEFAULT_FUTURES_POLICY,
  evaluateRisk: evaluateFuturesProposal
});
// Explicit reviewer approval is still required. This server does not submit an exchange order.
```

## OKX public USDT-SWAP market data
- `src/okx-public-swap-client.js` reads the public instruments, ticker, mark-price, and funding-rate endpoints without API credentials.
- It accepts only BTC-USDT-SWAP and ETH-USDT-SWAP, and rejects contracts that are not live, linear, and USDT-settled.
- It validates exchange response codes, JSON content type, response size, numeric fields, and request timeout; redirects are rejected.
- It returns contract value/currency, lot/minimum/tick sizes, last/bid/ask/mark prices, funding rate, next funding time, and the oldest market-data timestamp.
- This adapter is read-only public market data. It does not read account balances or positions, authenticate, submit/cancel orders, or distinguish demo from live account state.
- Public market data is not a Demo account connection. Do not use its snapshot as trusted account equity, open-position state, or an authoritative liquidation price.

## OKX Demo private account read-only adapter
- `src/okx-demo-readonly-account-client.js` is a separate, explicitly Demo-only adapter. It refuses to initialize unless `mode === "demo"`.
- It exposes only fixed GET operations: account balance, allowlisted BTC/ETH USDT-SWAP positions, same-time account/position risk snapshot, account configuration, isolated leverage information, bounded closed-position history retrieval, and USDT-settled fill-history retrieval for an allowlisted instrument.
- Every request includes the OKX Demo header `x-simulated-trading: 1`, uses the fixed official API host, signs the exact GET request path, rejects redirects, and validates HTTP/API responses and payload size.
- Supply `apiKey`, `secretKey`, and `passphrase` from a secret manager or protected runtime environment only. Never place credentials in chat, source files, client requests, logs, or GitHub commits.
- Create a dedicated OKX Demo API key with **Read-only** permission only. Do not grant Trade or Withdraw. The adapter contains no order placement, order cancellation, transfer, or withdrawal method.
- This module is not wired into the Preview HTTP server and does not start network requests on import. It has not been tested against a real Demo account. Account data returned by OKX must be validated and reconciled before it can be used as trusted Risk Engine state.

Official endpoint references:
- OKX [Get instruments](https://www.okx.com/docs-v5/en/#rest-api-public-data-get-instruments)
- OKX [Get ticker](https://www.okx.com/docs-v5/en/#rest-api-market-data-get-ticker)
- OKX [Get mark price](https://www.okx.com/docs-v5/en/#rest-api-public-data-get-mark-price)
- OKX [Get funding rate](https://www.okx.com/docs-v5/en/#rest-api-public-data-get-funding-rate)
- OKX [Get account balance](https://www.okx.com/docs-v5/en/#rest-api-account-get-balance)
- OKX [Get positions](https://www.okx.com/docs-v5/en/#rest-api-account-get-positions)
- OKX [Get account configuration](https://www.okx.com/docs-v5/en/#rest-api-account-get-account-configuration)

## Explicitly not implemented
No verified Preview runtime composition or deployed execution route, no production deployment, and no live account access or live trading. Source modules for the Demo execution coordinator, fixed-scope order signing/submission, durable one-time approval, and read-only reconciliation exist, but they are not wired into the Worker entrypoint and have not passed a real end-to-end Demo order test. The Worker HTTP entrypoint intentionally returns 404; scheduled account snapshots and the optional scheduled execution monitor are read-only. Do not enable the execution route until the isolated Preview Wrangler configuration, Google reviewer identity, dedicated execution Durable Object namespace, secret bindings, billing/free-tier evidence, and E2E recovery/protection tests are independently verified. No withdrawal, transfer, cancel, amend, or Live permission is authorized. Production remains disabled.


## Demo account-to-risk-state reconciliation
- `src/okx-demo-risk-state.js` converts explicitly tagged read-only Demo balance, position, and account-configuration snapshots into the state shape consumed by the Futures Risk Engine.
- It uses the USDT asset row `eq` for USDT equity; account `totalEq` is denominated in USD and is not substituted for USDT.
- It accepts only OKX Futures account mode (`acctLv=2`), net or long/short position mode, allowlisted linear USDT-settled SWAPs, isolated positions, and leverage at or below the configured cap.
- Position notional is calculated from contract count × contract value × fresh public mark price. Actual isolated `margin` and exchange-estimated `liqPx` are preserved as risk context.
- It rejects stale/missing market snapshots, mark-price divergence over 0.5%, cross margin, unsupported instruments, duplicate records, malformed values, and untrusted/non-Demo snapshots.
- The reconciler is pure; trusted server-side code must assemble its inputs. It is not wired into the Preview HTTP server or any order execution path.

Official OKX API docs: [account and position risk snapshot](https://www.okx.com/docs-v5/en/#rest-api-account-get-account-and-position-risk), [balance](https://www.okx.com/docs-v5/en/#rest-api-account-get-balance), [positions](https://www.okx.com/docs-v5/en/#rest-api-account-get-positions), [account configuration](https://www.okx.com/docs-v5/en/#rest-api-account-get-account-configuration), and [leverage info](https://www.okx.com/docs-v5/en/#rest-api-account-get-leverage).

## Demo risk-state provider composition
- `src/okx-demo-risk-state-provider.js` composes the Demo-only private read adapter, public instrument/mark-price client, isolated leverage-info lookup, and pure reconciler into a server-side `getRiskState()` provider.
- It reads OKX `account-position-risk` for same-time balance/position identity and uses its `ts` with a strict 5-second freshness limit. Because that endpoint exposes a reduced position shape, it separately reads detailed positions for margin, entry, mark, and liquidation fields, then compares instrument, side, margin mode, margin currency, and contract size. Any mismatch is rejected.
- It fetches market data only for currently open allowlisted positions, checks configured isolated leverage against each position's reported leverage, and rejects mismatches.

- The Demo adapter exposes read-only `getFillsHistory()` for the allowlisted USDT-margined SWAPs. It validates the bill ID, trade ID, fill timestamp, realized `fillPnl`, fee, position side, and requires `feeCcy=USDT`. OKX defines `fillPnl` as realized PnL from close-position fills (zero for opening fills); trading fees are separate and negative when charged.
- Fill history is currently a read-only reconciliation source, not an automatic ledger importer. Funding fees are not part of the fill record's `fillPnl + fee`; they must be reconciled from account bills before a complete realized-loss stream can be trusted. No risk metric is populated from incomplete fill-only data.

- The Demo adapter also exposes read-only `getPositionsHistory()` for allowlisted SWAP instruments, with validated cursors and pagination limits. OKX documents this endpoint as a last-three-month position-history feed and defines `realizedPnl` as PnL plus fees, funding fees, liquidation penalties, and settled PnL. These records are exposed for reconciliation only; no automatic importer is enabled because repeated/partial position-history updates must not be double-counted as separate realized-PnL events.
- A trusted strategy-loss ledger callback is mandatory and must return daily realized loss, weekly realized loss, and strategy drawdown. Missing metrics are rejected; the provider never assumes zero losses.
- This provider is not wired into the Preview HTTP server. It is a tested composition boundary only; actual Demo credentials, secret storage, and a real account connection remain unconfigured.


## Append-only strategy loss and equity ledger
- `src/sqlite-strategy-ledger.js` stores realized PnL events and equity snapshots in a separate SQLite ledger. Database triggers reject UPDATE and DELETE; event IDs are idempotent, and reuse with different content is rejected.
- Daily and weekly realized-loss metrics sum negative realized PnL events only (gross losses; profitable fills do not net away losses). The caller supplies explicit `dayStart`, `weekStart`, `now`, initial strategy equity, and snapshot freshness limit. No timezone or calendar boundary is silently assumed.
- Strategy drawdown is the maximum observed peak-to-trough decline across recorded equity snapshots, including the configured initial-equity baseline. A fresh equity snapshot is mandatory; missing or stale snapshots fail closed.
- `src/strategy-risk-metrics-provider.js` adapts this ledger to the Demo risk-state provider. The host must inject a trusted risk-window provider and must ingest verified realized-PnL and equity data from an authoritative source.
- The ledger is not yet connected to OKX fill/history ingestion, and it is not wired into the Preview HTTP server. The private adapter's positions-history read is a reconciliation input only, not an automatic PnL importer. No exchange data is fabricated and no missing metric defaults to zero.
- SQLite requires persistent storage, backups, restrictive filesystem permissions, and a single-host deployment model unless replaced with a shared transactional database. Append-only triggers protect against application-level mutation, not a privileged database administrator or filesystem tampering.


Official OKX reference for the read-only closed-position history endpoint: [Get positions history](https://www.okx.com/docs-v5/en/#rest-api-account-get-positions-history). The endpoint returns updated position-history records for the last three months; `realizedPnl` is an aggregate of PnL, fees, funding fees, liquidation penalties, and settled PnL. The implementation intentionally does not ingest these records automatically until cumulative/partial-close semantics are reconciled.


Official OKX reference for fill-level PnL and fee fields: [Get transaction details (last 3 months)](https://www.okx.com/docs-v5/en/#rest-api-trade-get-transaction-details-last-3-months). The adapter does not treat this partial data stream as complete strategy PnL until funding and any other account adjustments are reconciled.


## Demo funding bills read-only retrieval
- `getFundingBillsHistory({instId, after, before, begin, end, limit})` reads only `GET /api/v5/account/bills-archive` and requests BTC/ETH USDT-SWAP, USDT currency, isolated margin, linear contracts, and bill type `8`. It preserves all raw type-8 rows so pagination advances from the actual last bill ID; only subtypes `173` (expense) and `174` (income) are normalized into PnL events.
- It validates every raw row's bill ID, instrument, and type; target subtypes `173` / `174` additionally require timestamp, signed `balChg`, `pnl`, USDT currency, isolated margin, and consistent subtype/sign. Non-target type-8 rows advance the cursor but are not imported.
- OKX documents `balChg` as the signed account-balance change; funding expense subtype `173` and income subtype `174` are normalized using `balChg` exactly once. The adapter returns raw tagged type-8 rows; the bounded importer filters target subtypes while preserving the raw pagination boundary.
- Pagination is bounded to at most 100 rows per request. The importer persists a cursor per instrument/source stream transactionally. The endpoint covers only the last three months; a completed cursor walk is not proof that all strategy PnL components or account adjustments have been reconciled.
- No API credentials are configured, no Demo account is connected, and this method is not wired to the Risk Engine or Preview HTTP server.

Official OKX references: [Get bills details (last 3 months)](https://www.okx.com/docs-v5/en/#rest-api-account-get-bills-details-last-3-months) and [Get bill types](https://www.okx.com/docs-v5/en/#rest-api-account-get-bill-types).


## Demo PnL normalization and idempotent page ingestion
- `normalizeOkxDemoFill` creates one net cash-impact event per fill: `fillPnl + fee`. This retains negative trading fees and positive rebates; opening fills normally have zero `fillPnl` but their fee is still included.
- `normalizeOkxDemoFundingBill` records signed `balChg` exactly once. The API's separate `pnl` field is retained for audit only and is never added to `balChg`.
- `ingestOkxDemoPnlPage` accepts only tagged `OKX_DEMO_PRIVATE_REST` envelopes with `mode=demo` and `readOnly=true`. It validates the entire supplied page before the first ledger write, uses deterministic event/source references, and relies on the ledger's unique constraints for safe retries.
- A storage failure part-way through a page can leave a partial page; retry is safe because prior rows are idempotent. This is not a multi-event atomic transaction.
- This is a page-level normalizer/ingestor only. It does not fetch or paginate, maintain durable cursors, prove that the 3-month API history is complete, reconcile account bills against fills, or create equity snapshots. It is not wired to the Demo risk-state provider, Preview HTTP server, or Risk Engine.
- Funding bills and fills are separate source streams. Do not ingest funding from position-history `realizedPnl` as well, because OKX documents that position-history realized PnL already includes PnL, fee, funding fee, liquidation penalty, and settled PnL. That would double-count components already ingested from fills and funding bills.

Official OKX references: [fills history](https://www.okx.com/docs-v5/en/#rest-api-trade-get-transaction-details-last-3-months), [bills archive](https://www.okx.com/docs-v5/en/#rest-api-account-get-bills-details-last-3-months), [positions history](https://www.okx.com/docs-v5/en/#rest-api-account-get-positions-history).


## Bounded Demo history pagination
- `collectOkxDemoHistoryPages({fetchPage, instId, after, limit, maxPages})` walks OKX's newest-first billId pages sequentially. It advances using the last (oldest) `billId` from each page as the next `after` cursor, because OKX defines `after` as records earlier than that bill ID.
- Every page is checked for instrument identity, numeric bill IDs, newest-first ordering, cross-page duplicates, and strict cursor advancement. Any inconsistency aborts collection instead of silently skipping or double-counting records.
- The page limit is 1–100 rows; the page cap is 1–100. If the cap is reached while the last page is full, the result explicitly says `complete: false` and returns `nextAfter` for a caller to persist and resume. A short or empty page is treated as the end of the currently traversed result set.
- This paginator is transport-agnostic and must be called with an injected read-only Demo client method such as `getFillsHistory` or `getFundingBillsHistory`. It does not create a network connection itself, write ledger rows, persist cursors, schedule polling, or prove historical coverage beyond the endpoint's documented three-month window.
- For a durable importer, persist the cursor and page checkpoint transactionally with the ledger write, and reconcile the initial high-water mark / oldest cursor across both streams. Until that atomic checkpointing exists, do not mark a synchronization run complete or feed it into Risk Engine.

Official OKX references: [bills archive pagination](https://www.okx.com/docs-v5/en/#rest-api-account-get-bills-details-last-3-months) and [general pagination behavior](https://www.okx.com/docs-v5/en/#overview-pagination).


## Atomic Demo PnL import checkpoints
- Migration `003_import_checkpoints.sql` adds one durable checkpoint per instrument/source stream (fills or funding) plus an append-only checkpoint audit.
- `SqliteStrategyLedger.commitRealizedPnlImportPage()` appends every normalized event in a fetched page, updates its cursor, and writes the checkpoint audit row inside one `BEGIN IMMEDIATE` transaction. If any event insert or checkpoint write fails, SQLite rolls back the whole page and cursor together.
- The ledger rejects source/instrument mismatches, duplicate references within a page, non-advancing billId cursors, missing cursors on non-final pages, and any further writes after a stream is marked complete. Checkpoints and audit survive process restarts.
- `commitOkxDemoPnlImportPage()` connects the Demo-only tagged page envelope to the atomic ledger method. The caller must supply the page's actual oldest raw `billId` as `cursorBillId`, even when that page is the final short page; an empty terminal page may use `null`.
- This is a transactional page-commit primitive, not a running importer. It does not fetch OKX pages, persist network retry state before the first commit, schedule background polling, establish historical completeness, reconcile other balance adjustments, or create equity snapshots. Do not connect it to Risk Engine until all relevant PnL components and account-equity reconciliation are complete.


## Bounded resumable Demo history importer
- `syncOkxDemoPnlHistory({mode, accountClient, ledger, limit, maxPagesPerStream})` is the bounded orchestration layer for the four independent streams: BTC/ETH fills and BTC/ETH funding.
- Each stream resumes from its own durable SQLite checkpoint, fetches at most the configured number of pages per run, validates the tagged Demo/read-only response, normalizes eligible rows, and commits the page plus cursor atomically. A failed fetch or invalid page does not advance that stream's cursor.
- The importer is strictly Demo-only and read-only: it has no order, amend, cancel, transfer, or withdrawal capability. Completed streams are skipped on subsequent runs.
- Funding pagination deliberately advances across every raw bill of requested type 8, while importing only funding subtypes 173/174. This prevents a page containing only another type-8 subtype from being mistaken for end-of-history. Such non-target rows advance the cursor but do not become PnL events.
- The page budget is bounded to 1–20 pages per stream and each page to 1–100 rows. The caller is responsible for invoking the function on a schedule; this module does not create a background worker, timer, credential store, or 24/7 service.
- This is still not an authoritative complete strategy PnL feed. It only imports fills and isolated funding events returned by these endpoints. Liquidation penalties, settled PnL, other account adjustments, historical coverage boundaries, and equity snapshots must be reconciled before the resulting ledger can drive Risk Engine decisions.
- Credentials must be supplied to the Demo-only account client by a secure runtime secret store. Never paste API secrets into chat or commit them to the repository. No credentials are configured by this change.


## Timestamped Demo equity snapshots
- `syncOkxDemoEquitySnapshot({mode, accountClient, ledger, clock, maxAgeMs})` reads the timestamped `getAccountPositionRisk` response and appends one equity snapshot using exactly one USDT `balData[].eq` row.
- It ignores `totalEq` (USD-denominated aggregate), requires a trusted Demo/read-only envelope, one unambiguous USDT row, positive finite equity, and a non-future snapshot within the configured age limit.
- Snapshot event IDs and source references are deterministic from the exchange snapshot timestamp. Reprocessing the same unchanged snapshot is idempotent through the strategy ledger; conflicting content at the same timestamp fails closed.
- This module only records an equity observation. It does not reconcile deposits, withdrawals, transfers, liquidation penalties, settled PnL, or other balance adjustments. A fresh equity snapshot is necessary for risk metrics but is not proof that imported fills/funding explain every equity movement.
- It is not scheduled or connected to the Preview server/Risk Engine. No Demo credentials are configured.


## Demo PnL reconciliation diagnostics (not Risk Engine input)
- `reconcileOkxDemoPnl()` compares allowlisted isolated SWAP position-history aggregates with the strategy ledger's imported fill and funding events over an explicitly supplied time window.
- It validates the exchange aggregate identity `realizedPnl = pnl + fee + fundingFee + liqPenalty + settledPnl`, and reports each component separately, including liquidation penalties and settled PnL that are not imported by the fill/funding importer.
- It reports `HISTORY_INCOMPLETE`, `EXCHANGE_COMPONENT_MISMATCH`, `RECONCILIATION_GAP`, or `MATCHED_NOT_PROOF_OF_COMPLETENESS`. The last status is deliberately not called "complete" or "verified".
- Position history is an aggregate position feed keyed by position ID/update time; fills and funding are event feeds. Opening fills/fees can precede the chosen window, and position-history rows may represent a different accounting boundary. A numeric difference is a diagnostic requiring investigation, not an instruction to add a balancing adjustment.
- The function is pure, read-only, and returns `riskEngineEligible: false` in every case. It does not write ledger rows, synthesize missing PnL, or authorize trades.
- The caller must fetch and validate the complete history window independently. This module does not paginate the position-history endpoint or prove historical coverage.
- OKX documents position-history `realizedPnl` as `pnl + fee + fundingFee + liqPenalty + settledPnl`; this is why position history must not be ingested as an additional PnL stream alongside fills and funding.


## Demo positions-history pagination
- `collectOkxDemoPositionHistoryPages({mode, accountClient, instId, limit, maxPages})` paginates the read-only `getPositionsHistory()` endpoint using its documented `uTime` cursor. It does not reuse the fills/funding billId paginator.
- Rows must be newest-first by `uTime`; equal timestamps are allowed within one page because OKX documents that records sharing a `uTime` are returned together. The next page must be strictly older than the prior page's oldest timestamp.
- The page budget is bounded. If exhausted, the result returns `complete:false` and a resumable `nextAfter`; it never labels a partial result complete.
- The paginator validates Demo/read-only envelopes, allowlisted isolated SWAP instrument, position ID, timestamp ordering, duplicate position IDs, and response size bounds. It is read-only and does not persist a checkpoint.
- The resulting records can be passed to `reconcileOkxDemoPnl()` only after the caller has completed pagination for the requested time window. A bounded partial result must set `positionsHistoryComplete:false`.


## All-USDT account bills and cash-balance reconciliation
- `getAccountBillsHistory({after, begin, end, limit})` reads `GET /api/v5/account/bills-archive` with only `ccy=USDT` as a classification filter. It intentionally does not filter by `instType`, bill `type`, or `subType`, because transfers and account-level balance adjustments may not carry a SWAP instrument.
- The response is tagged as Demo/read-only and validates every USDT row's bill ID, timestamp, type, subtype, and signed `balChg`. The method is read-only and does not expose a transfer/write API.
- `collectOkxDemoAccountBillsPages()` walks the newest-first bill IDs with the documented `after` cursor (records earlier than the supplied ID). It is bounded and returns `complete:false` plus `nextAfter` when its page budget is exhausted.
- `reconcileOkxDemoCashBalance()` compares the change in the USDT currency row's `cashBal` between two authenticated account-balance snapshots with the sum of all USDT bill `balChg` records in the open-exclusive / close-inclusive timestamp window.
- It groups changes by raw `type:subType`, explicitly flags transfer type `1` subtypes `11` and `12`, and never treats transfers as trading PnL. It excludes `eq`, `totalEq`, unrealized PnL, USD valuation, and margin equity from this cash-only reconciliation.
- Possible outcomes are `HISTORY_INCOMPLETE`, `CASH_BALANCE_RECONCILIATION_GAP`, or `MATCHED_NOT_PROOF_OF_COMPLETENESS`. Even a match is only a diagnostic: endpoint retention, delayed updates, other currencies/accounts, and exchange adjustments may still matter.
- This is deliberately not wired to the realized-PnL ledger, Risk Engine, Approval Gate, or order execution. A cash-balance match is not evidence that realized trading PnL is complete.


## Durable raw account-bills ledger and resumable importer
- Migration `004_account_bills_ledger.sql` adds a separate append-only raw USDT account-bills table, cursor checkpoint, and checkpoint audit. UPDATE/DELETE triggers protect stored bill rows and checkpoint audit rows against ordinary SQL mutation.
- `SqliteStrategyLedger.commitAccountBillsImportPage()` commits each raw page and its cursor in one `BEGIN IMMEDIATE` transaction. A failed row insert rolls back all rows and the checkpoint update.
- Raw bill rows retain the full exchange JSON, plus indexed bill ID, event timestamp, type, subtype, and signed USDT balance change. Bill IDs are unique; re-importing an already stored bill is rejected rather than silently counted twice.
- `syncOkxDemoAccountBills()` fetches one page at a time, commits it immediately, resumes from the last committed bill ID, and obeys a bounded per-run page budget. A full terminal page is followed by an empty page on a later request to establish completion. An empty or short page marks the retained-history scan complete.
- The account-bills stream is intentionally separate from `strategy_ledger_events`. It does not create realized-PnL events, does not alter existing fills/funding imports, and is not connected to the Risk Engine.
- The importer only covers the account-bills history the exchange endpoint makes available (currently up to three months). Completion means the bounded endpoint scan reached its end, not lifetime account history or full economic classification.
- SQLite requires a persistent local filesystem and a single-writer deployment model. It is not yet suitable for ephemeral/serverless or multi-host deployment without a shared transactional database. SQL triggers are not tamper-proof against a database administrator or filesystem-level modification.


## Live OKX bill subtype catalog and conservative bill classification
- `getAccountBillSubtypes({type})` reads the official read-only `GET /api/v5/account/subtypes` endpoint with the mandatory Demo header. The returned catalog is tagged as Demo/private/read-only data and validates unique type and subtype IDs.
- `classifyOkxDemoAccountBills({mode,accountBills,subtypeCatalog})` matches every raw USDT bill to the current catalog and applies only conservative, explicit rules:
  - Transfer type 1, subtypes 11/12: cash movement, excluded from trading PnL.
  - Margin-transfer type 6, subtypes 160/161/162: margin allocation movement, excluded from trading PnL.
  - Funding type 8, subtypes 173/174: requires de-duplication against the dedicated funding stream; never imported here.
  - Trade type 2, recognized trade subtypes: requires fill/position-history reconciliation; never imported here.
  - Liquidation/ADL categories: review-required.
  - Any missing or unrecognized mapping: review-required.
- The classifier emits no PnL events and always returns `riskEngineEligible:false`. Descriptions from the live catalog must agree with the expected semantic labels before a known numeric pair is classified.
- This is a diagnostic classification, not a complete account accounting model. It does not establish that all balance changes are attributable to the allowlisted BTC/ETH Futures strategy.


### Import scope and durable classification
- The raw account-bills importer deliberately does not accept `begin` or `end` time filters. This prevents a resumed cursor from silently continuing under a changed or narrower history window. The underlying read-only API client may still expose filters for controlled diagnostic reads, but the resumable full-history importer always uses the same unfiltered USDT stream.
- `classifyPersistedOkxDemoAccountBills({mode,ledger,subtypeCatalog})` classifies the durable raw ledger against the current Demo subtype catalog and includes its persisted checkpoint state. It returns `HISTORY_INCOMPLETE` until the raw-bills stream checkpoint is complete; it always remains diagnostic-only and `riskEngineEligible:false`.


### Ledger-backed cash-balance reconciliation
- `reconcileOkxDemoCashBalanceFromLedger({mode,openingSnapshot,closingSnapshot,ledger})` reads raw USDT bills from the durable account-bills ledger and derives history completeness only from the persisted import checkpoint. Callers cannot assert completeness with a free boolean.
- It compares all bill balance changes in the open-exclusive / close-inclusive snapshot window with the change in USDT `cashBal`. A numeric match with an incomplete import remains `HISTORY_INCOMPLETE`; even a complete match remains `MATCHED_NOT_PROOF_OF_COMPLETENESS`.
- The diagnostic never creates balancing entries, never classifies transfers as PnL, and always returns `riskEngineEligible:false`.


### Checkpoint-backed end-to-end PnL reconciliation
- `reconcileOkxDemoPnlFromLedger({mode,btcPositionsHistory,ethPositionsHistory,ledger,windowStart,windowEnd})` composes the two instrument-specific position-history paginator results with the SQLite realized-PnL event ledger.
- It derives positions-history completeness from both paginator results and fills/funding completeness from all four durable stream checkpoints (BTC/ETH fills and BTC/ETH funding). No caller-supplied completeness boolean is accepted.
- It rejects wrong-instrument paginator envelopes and duplicate event IDs/source references before summing imported PnL.
- Status priority preserves missing position-history coverage as `HISTORY_INCOMPLETE`, then missing fills/funding coverage as `PNL_IMPORT_INCOMPLETE`, followed by component mismatch or reconciliation gap.
- This remains a read-only diagnostic and always returns `riskEngineEligible:false`; a complete scan only covers the endpoint's retained history window and is not proof of lifetime account completeness.


### Durable positions-history import and reconciliation
- Migration `005_positions_history_ledger.sql` adds an append-only raw positions-history table, one independent checkpoint per BTC/ETH SWAP instrument, and append-only checkpoint audit.
- `syncOkxDemoPositionsHistory({mode,accountClient,ledger,instId,limit,maxPagesPerRun})` imports bounded pages using the OKX `uTime` cursor. Each page and checkpoint update commit atomically; interrupted runs resume from the stored cursor.
- Equal `uTime` rows are accepted within a page; subsequent pages must be strictly older. Duplicate position IDs, wrong instruments, cross margin, malformed timestamps, and non-advancing cursors fail closed.
- `getPositionsHistory(instId)` returns the durable raw aggregate records. They are never inserted into the realized-PnL event ledger.
- `reconcileOkxDemoPnlFromPersistentLedger({mode,ledger,windowStart,windowEnd})` derives positions-history completeness from the two SQLite checkpoints and fills/funding completeness from four independent PnL checkpoints.
- A complete scan is bounded by the exchange endpoint's available retention. It is not proof of lifetime history completeness and never makes the result Risk Engine eligible.


### Incremental positions-history refresh
- OKX documents positions-history as an updated position record, not an immutable per-fill event. A `posId` can remain stable through partial closes, and may expire after 30 days following a full close. The endpoint returns the latest update per position ID and all rows sharing a `uTime` in the current page.
- Migration `006_positions_history_versions.sql` adds append-only position versions keyed by instrument, position ID, and `uTime`, plus a per-instrument refresh high-water mark and append-only refresh audit.
- `commitPositionsHistoryRefreshPage()` stores new versions atomically. An exact retry is idempotent; different content for the same position ID and timestamp fails closed.
- `getPositionsHistory()` now returns the latest version per position ID across the original baseline and incremental versions, so reconciliation does not count multiple updates of the same position as separate closed positions.
- `syncOkxDemoPositionsHistoryUpdates()` requires the original retained-history baseline to be complete, scans newest-first from the top, stores records at or newer than the prior high-water timestamp, and stops once it reaches that timestamp. It is bounded per run and safe to retry; if the page budget is exhausted it reports continuation required and the next run starts at the top again.
- Position versions remain audit-only and are never converted into realized-PnL events. The reconciliation remains `riskEngineEligible:false`.
- The endpoint exposes only the last three months. This refresh cannot recover data older than the exchange retention window or prove lifetime accounting completeness.

- Refresh completion is now strict: a run is complete only when it reaches the prior high-water `uTime`. If the endpoint returns a short/empty page first, it reports `HISTORY_GAP` and leaves completeness false; if the page budget is reached first, it reports `CONTINUATION_REQUIRED`. Neither case is promoted to a successful refresh.
