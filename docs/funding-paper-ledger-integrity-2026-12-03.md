# Funding Paper Ledger Integrity Checks

The Funding Paper ledger is simulation-only. It does not connect to private OKX endpoints or submit orders.

## Load-time reconciliation

The loader rejects a ledger unless all of the following hold:

- The root schema and every position explicitly declare `PAPER_ONLY` and `ordersEnabled: false`.
- Position keys, position IDs, states, and closed-trade records reconcile.
- Every funding event ID is deterministic for its position, swap instrument, and settlement timestamp.
- Funding settlements occur strictly after entry and no later than close.
- Each event's reported notional equals base quantity multiplied by its mark price.
- Each event's amount equals reported notional multiplied by its funding rate.
- Per-position funding totals reconcile to the sum of its event amounts, and the global settlement index has no missing, orphaned, or duplicate IDs.
- Closed-trade fees reconcile to the recorded fills and fee rate.
- Closed-trade net PnL is independently recomputed from both legs, Funding, and fees; it must match both the trade and position records.

## Regression coverage

Tests include malformed JSON, inconsistent funding totals, orphan settlement IDs, altered Funding amounts even when totals are changed to match, settlements after close, and PnL corruption applied to both the trade and position records.

These controls validate accounting integrity only. They do not demonstrate that the strategy has positive expected returns after real execution costs.
