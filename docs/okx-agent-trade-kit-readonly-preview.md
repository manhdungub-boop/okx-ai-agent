# OKX Agent Trade Kit — read-only Preview integration

## Status

Design/integration preparation only. This repository does not embed or launch the OKX Agent Trade Kit MCP server. No external package was installed, no credentials were added, and no Worker was deployed.

## Why this is a companion process, not a Worker dependency

The official `@okx_ai/okx-trade-mcp` package exposes an MCP server over stdio. It is intended to run as a local process managed by an MCP-compatible client. A Cloudflare Worker request handler cannot spawn and supervise that long-lived stdio process. Do not add the MCP package to the Worker bundle or attempt to run its CLI from the Worker.

The repository already contains a separate public OKX USDT-SWAP market-data client. Keep that implementation as the Worker-side market-data boundary. The official Agent Trade Kit may be used as a separate developer-side MCP companion after a supported always-on/local Node.js host is selected.

## Approved read-only launch profile

Use the public market module only. It requires no API key and cannot access private account endpoints:

```sh
npx -y @okx_ai/okx-trade-mcp --modules market --read-only
```

Equivalent MCP client configuration:

```json
{
  "mcpServers": {
    "okx-market-readonly": {
      "command": "npx",
      "args": [
        "-y",
        "@okx_ai/okx-trade-mcp",
        "--modules",
        "market",
        "--read-only"
      ]
    }
  }
}
```

Do not configure a `live` or `demo` profile for this stage. Do not add `spot`, `swap`, `account`, `bot.grid`, `bot.dca`, or other trading/account modules. The market module is public data only.

## Paper Trading boundary

Paper Trading remains inside this repository's existing simulation and risk-engine components. Agent Trade Kit market observations may be considered as a future read-only market-data source only after an explicit adapter is implemented and tested. They must never be treated as authenticated Demo account equity, positions, liquidation prices, or realized PnL.

No market signal may bypass the existing risk checks, freshness checks, instrument allowlists, simulated portfolio limits, or approval requirements. Paper orders must remain simulated ledger events; they must not be translated into OKX order API calls.

## Mandatory safety invariants

- `OKX_DEMO_EXECUTION_ENABLED=false`
- `OKX_DEMO_ORDER_WRITES_ENABLED=false`
- No live profile, API key, secret, or passphrase in source, MCP config, logs, or Git.
- No order placement, amend, cancel, transfer, withdrawal, or bot-management tool exposed.
- No Production Worker, DNS, D1 Production, secret, or Cloudflare account changes.
- No paid hosting, paid API, or auto-top-up.
- Any future bridge must default-deny unknown MCP tools and allowlist public market read methods only.

## Verification gates before implementation

1. Select a persistent Node.js runner that is already available at no additional cost; do not assume a Cloudflare Worker can host stdio MCP.
2. Pin and review the official package version, license, provenance, dependency tree, and security advisories before installation.
3. Implement a narrow adapter that accepts only validated public market responses and emits the existing repository's normalized market snapshot shape.
4. Add unit tests for malformed responses, timeouts, stale data, unexpected tool names, and any attempt to invoke a write-capable method.
5. Prove Paper Trading writes only to the simulated ledger and makes zero authenticated OKX order API calls.
6. Keep the integration in Preview and leave all execution/order-write flags false.


## Preview implementation progress — public candle to Paper Trading boundary

A separate adapter, `src/okx-public-paper-candle-adapter.js`, now reads the official public OKX candles endpoint for the existing BTC/ETH USDT-SWAP allowlist. It accepts only confirmed candles, validates OHLC consistency, timestamp freshness (with a per-request age ceiling for longer candle intervals), response size/content type/API status, and uses GET-only requests with redirects rejected. The returned OKX SWAP candle volume is labelled as contract volume, not base-asset volume.

The adapter returns the one-bar shape consumed by the existing offline Paper Trading pipeline. Its `availableQty` is deliberately **not** inferred from exchange volume or order-book depth: the caller must provide an explicit `maxFillQty` simulation cap. The output labels this as a caller-supplied simulation assumption, not exchange liquidity. This prevents paper fills from being misrepresented as realistic executable liquidity.

`src/okx-public-paper-cycle.js` now composes that adapter with the existing `runPaperTradingPipeline`: it validates the market-data provenance and instrument identity, then records only simulated fills in the Paper Trading ledger. It has no private OKX client or order API dependency. The caller must still supply an explicit simulated fill cap and reviewed fee/funding assumptions. Tests are in `test/okx-public-paper-candle-adapter.test.js` and `test/okx-public-paper-cycle.test.js`; `npm test` discovers both, and the syntax-check script includes both new modules. A historical, isolated Node.js 22.16.0 check ran 3 adapter contract tests plus all 5 cycle tests (8/8 passed), using the adapter, cycle, pipeline, and paper-execution source as they existed before the latest contract-metadata and lot/minimum/tick-increment validation edits; the ledger was an isolated test double. This result does not verify the current branch head, does not exercise the SQLite ledger, and is not a full repository test run. The latest branch edits have not yet been executed locally or in CI. An earlier isolated adapter-only test run also passed 4/4. The cycle now validates the ledger, order, candle interval, simulated fill cap, fees/funding assumptions, and freshness policy before fetching market data, and checks the kill switch before the fetch (the pipeline checks again before writing). GitHub Actions CI and the full repository suite remain unverified. No exchange account credentials, private endpoints, order methods, or Worker wiring were added.

## Official references

- OKX Agent Trade Kit: https://github.com/okx/agent-trade-kit
- OKX Agent Trade Kit configuration: https://github.com/okx/agent-trade-kit/blob/github-main/docs/configuration.md
- OKX Agent Trade Kit architecture: https://github.com/okx/agent-trade-kit/blob/github-main/ARCHITECTURE.md

## Funding sign correction — perpetual swap Paper Trading

The offline simulator now preserves the signed funding cash flow: positive funding rates charge long (buy) positions and credit short (sell) positions; negative rates reverse the direction. This follows OKX's published perpetual funding direction. The estimate remains simplified: it applies the caller-supplied rate and period count to the simulated fill notional, and does not model exact settlement timestamps, changing position size/mark value per settlement, or contract-specific face-value conversion. Do not treat it as a broker statement or realized exchange funding.

Focused local Node.js 22.16.0 source-level checks for the four funding-direction cases were previously reported as 2/2 in an isolated harness, not a full repository test run or CI result. Additional SQLite pipeline integration coverage has now been added for negative funding receipts on a long (negative rate) and a short (positive rate). Inspection confirmed that the ledger already accepts signed funding values (`finite(fundingUsdt)`); no ledger validation change is required. The new SQLite integration tests have not yet been executed in this session.

Official references: https://www.okx.com/help/perps-funding-fee-mechanism and https://www.okx.com/en-gb/help/funding-fees-for-perpetual-contracts-faq

## Contract-unit reconciliation — implementation present, validation pending

The earlier gap has been addressed in the Preview branch: public OKX instrument metadata now supplies the contract face value, lot size, minimum size, and price tick. The public cycle rejects orders whose contract count, simulated fill cap, or limit price violates the fetched instrument increments. Fees, signed funding, SQLite realized/unrealized PnL, and FIFO PnL all use the contract face value. Do not evaluate strategy profitability until the complete test suite and independent accounting checks pass.

## Contract-unit normalization — implementation added, verification pending

The public candle adapter now fetches confirmed candles and the public SWAP instrument specification. It accepts only allowlisted BTC/ETH linear USDT-settled contracts with the expected base currency, positive ctVal, ctMult, lotSz, minSz and tickSz, and live instrument state. Effective base-asset face value is normalized as ctVal × ctMult. The snapshot carries contractValue, contractValueBase, contractMultiplier, lotSize, minSize, priceTick, contractValueCurrency, and settlementCurrency; missing, inverse, inactive, wrong-settlement, or malformed metadata is rejected.

Paper execution now treats order and fill quantities as contract counts. USDT notional for fees and funding is calculated as contracts × (ctVal × ctMult) × fill price. The SQLite paper ledger stores the contract multiplier with each immutable fill event and uses it for realized and unrealized PnL. Open positions cannot silently change contract multipliers; a new multiplier is accepted only after the position is flat. FIFO performance reconciliation also multiplies gross PnL by the recorded contract value. The cycle verifies base/settlement currencies before writing.

**Compatibility gate:** older paper fill events created before this change do not contain contractValue. Replay now fails closed with LEGACY_PAPER_FILL_REQUIRES_CONTRACT_RECONCILIATION; do not silently assume a multiplier of 1 or rewrite immutable events. Any existing paper database must be separately audited and reconciled against the historical instrument specification before it can be reused.

Focused tests were added/updated for BTC/ETH contract metadata, contract multipliers, lot/minimum/tick rules, contract-scaled fees/funding, SQLite mark-to-market and realized PnL, multiplier changes while a position is open, and FIFO accounting. These changes have been committed to the feature branch, but the full test suite and GitHub Actions results have not yet been verified. No live OKX request, Demo order, or Production deployment was performed.


## CI runner blocker — 2026-12-06

Preview CI was expanded to push on feat/** and fix/** so this feature branch is tested. Multiple push-triggered runs were created, but GitHub marked each job failed before any step executed; the job records had runner_id 0, no runner name, and empty steps arrays. One explicit retry also had the same pre-execution failure. The separate Cloudflare Workers Builds check still fails because okx-ai-agent-preview does not exist in the isolated account. Neither failure is a test assertion result. Do not deploy or create a Worker to clear this status; use a verified free CI runner or inspect the GitHub Actions runner/quota configuration first.


## Public repository CI cost boundary — 2026-12-06

The repository is now public. GitHub documents standard GitHub-hosted runners for public repositories (including `ubuntu-latest`) as free and unlimited. The Preview CI workflow uses `runs-on: ubuntu-latest`, not a larger runner. Prefer GitHub-hosted standard runners for this repository's tests; do not enable Runzumi billing or repository execution while its workspace reports `billing_inactive`. Public visibility does not make repository contents private: review all branches and commit history for accidentally committed credentials, rotate any exposed credential immediately, and keep all secrets in protected repository/environment secrets or the external secret manager. A clean text search of the default branch is not a complete historical secret audit.
