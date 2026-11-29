# Incremental history `HISTORY_GAP` recovery runbook

## Purpose

A stream enters `HISTORY_GAP` when the OKX history endpoint returns a short or empty page before the exact previously successful high-water bill ID is encountered. The last-successful high-water must not be advanced in this condition.

OKX history endpoints have finite retention. Retrying the same request, lowering the target, or treating an empty page as completion is not recovery.

## Immediate containment

1. Stop automatic retries for the affected stream. The importer already refuses to restart a `HISTORY_GAP` stream.
2. Preserve a read-only copy of the SQLite database and record the stream key, target high-water, last successful high-water, cursor, cycle start, and full append-only refresh audit.
3. Keep reconciliation freshness blocked for the affected stream. Do not change the state row manually.
4. Do not edit the database with SQL, delete audit rows, or change the target/cursor to make the stream appear complete.

## Evidence required before recovery can be implemented

A recovery proposal must include all of the following:

- An authoritative export or archive that covers the entire missing bill-ID interval from the last successful high-water through the replacement baseline.
- Source identity, export time, account/environment identity, instrument/currency scope, and cryptographic checksum for the evidence file.
- A validated newest-first sequence with unique decimal bill IDs, no unexplained gaps, and complete payloads.
- For PnL streams, a one-to-one normalized event set for every eligible fill or funding subtype; funding traversal must still include all type-8 bills, including non-PnL subtypes.
- For account bills, the complete USDT bill set, stored separately from realized PnL.
- A reconciliation report showing that importing the evidence does not duplicate or conflict with existing ledger events or account-bill IDs.

## Controlled recovery design

There is currently **no supported operator recovery command**. Recovery must not be performed by directly changing SQLite rows.

The implementation should be delivered as a separate reviewed Preview change. It must import and validate the evidence transactionally, retain the original `HISTORY_GAP` audit, append an immutable recovery attestation (operator, evidence checksum, source, covered interval, row counts, and timestamp), and only then establish a new baseline watermark. Any missing or conflicting evidence must leave the stream fail-closed.

The recovery transaction must be idempotent and tested for database restart, duplicate evidence, conflicting payloads, interrupted writes, and rollback. PnL and account-bills recovery must remain separate.

## Current disposition

Until the controlled evidence-import workflow exists and passes CI, the only safe disposition is to leave the stream in `HISTORY_GAP`, keep freshness unverified, and escalate for manual data-source investigation. This is intentional fail-closed behavior, not an operational retry condition.
