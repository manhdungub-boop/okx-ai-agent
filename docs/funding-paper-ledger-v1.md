# Funding Paper Ledger V1

## Scope and safety
- Accounting-only module for a matched LONG Spot / SHORT linear USDT Swap paper position.
- No exchange client, credentials, private endpoints, order endpoint, leverage, transfer, withdrawal, or live execution.
- State is explicitly tagged `PAPER_ONLY` and `ordersEnabled: false`.
- The ledger is not yet wired to auto-open positions from scanner candidates or to fetch funding history. That integration requires separate review and tests.

## Accounting model
- Entry simulates buying Spot at ask and selling Swap at bid, with configured adverse slippage.
- Positive funding is credited to the short Swap leg; negative funding is debited.
- Settlement event IDs use instrument + exchange funding timestamp to make repeated ingestion idempotent.
- Exit simulates selling Spot at bid and buying Swap at ask, with adverse slippage.
- Net realized PnL includes both legs, funding received/paid, and fees on all four fills.

## Controls
- Requires explicit positive contract count, base quantity, and target paper notional.
- Checks base quantity against linear contract face value and mark reference.
- Rejects duplicate position IDs, settlement before entry, invalid timestamps, non-finite values, unsafe fee/slippage inputs, and invalid state modes.
- Writes JSON atomically using a temporary file and replace.
- The test suite covers both funding signs, duplicate settlement, paired-leg PnL, fee accounting, persistence, and fail-closed behavior.

## Next validation gates
1. Add exchange instrument lot-size / minimum-size validation before deriving contract quantity.
2. Add read-only funding-rate-history ingestion with pagination and freshness checks.
3. Add deterministic position lifecycle policy, max holding time, basis exit guard, and drawdown limits.
4. Persist snapshots between scheduled runs with tested recovery and artifact retention.
5. Only then enable a low-frequency schedule; do not claim continuous 24/7 operation.
