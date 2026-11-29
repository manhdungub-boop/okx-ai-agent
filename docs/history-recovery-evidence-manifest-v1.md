# HISTORY_GAP recovery evidence manifest contract (v1)

## Status and security boundary

This document defines an evidence envelope for a future, separately reviewed recovery workflow. It does **not** implement recovery, import rows, change cursors, replace a baseline, or clear `HISTORY_GAP`.

A structurally valid manifest is not proof that an archive is authoritative or complete. The future operator workflow must independently authenticate the source signature against an out-of-band trusted-key policy and verify the referenced evidence bytes before any import is considered. A checksum supplied by the same untrusted party as the file detects accidental/tampered bytes only when compared with a trusted digest; it does not establish provenance.

Until that workflow exists, all streams remain fail-closed and no manual SQL edits are permitted.

## Canonical manifest fields

The v1 envelope is UTF-8 JSON with these required fields:

| Field | Contract |
| --- | --- |
| `schema_version` | Exact string `okx-history-recovery-evidence/v1`. |
| `environment` | Exact string `demo`; live/production evidence is rejected. |
| `stream_key` | One of `fills:BTC-USDT-SWAP`, `fills:ETH-USDT-SWAP`, `funding:BTC-USDT-SWAP`, `funding:ETH-USDT-SWAP`, `account-bills:USDT`. |
| `source` | Stable source-system identifier, export job ID, and source record locator. No API secrets or credentials. |
| `account_scope` | Non-secret, stable account fingerprint; never an API key, UID credential, or access token. |
| `exported_at` | RFC 3339 timestamp with explicit UTC offset. |
| `coverage` | `from_bill_id_exclusive` (prior trusted high-water) and `to_bill_id_inclusive` (replacement high-water), both decimal strings. The upper bound must be greater than the lower bound using BigInt semantics. |
| `scope` | Explicit instrument and currency. PnL streams require the instrument matching the stream key; account-bills requires currency `USDT` and no instrument. |
| `row_count` | Positive safe integer equal to the number of evidence records. |
| `ordering` | Exact string `newest-first`; records must be strictly descending by decimal bill ID under BigInt comparison. |
| `bill_ids_sha256` | Lowercase 64-character SHA-256 of the canonical UTF-8 JSON array of bill ID strings, preserving record order. |
| `evidence_sha256` | Lowercase 64-character SHA-256 of the exact evidence-file bytes. |
| `completeness_attestation` | Source-issued attestation ID and statement that the export covers the complete requested interval and scope. This is a claim until its issuer is authenticated. |
| `signature` | Signature algorithm, key ID, and detached signature over the canonical manifest payload excluding this `signature` member. Key trust must be configured out of band; keys embedded only in the manifest are not trusted. |

## Validation rules

1. Reject unknown schema versions, missing required fields, unexpected environment values, unknown stream keys, malformed timestamps, non-decimal IDs, leading-zero IDs (except `0`), unsafe numeric row counts, and malformed SHA-256 values.
2. Reject duplicate bill IDs and any sequence that is not strictly newest-first. Compare bill IDs as arbitrary-precision decimal integers; never coerce them to JavaScript Number.
3. Require the first record ID to equal `to_bill_id_inclusive`. Require the final sequence to cross the prior high-water boundary according to the stream-specific importer contract; do not assume bill IDs are contiguous. Numeric gaps alone cannot prove missing records or completeness.
4. Require `row_count` to equal the actual parsed record count, and recompute both digests from the exact bytes and canonical bill-ID array.
5. Enforce stream-specific scope. Funding evidence must preserve every traversed type-8 bill, including non-PnL subtypes; only the existing supported PnL subtypes may normalize into realized PnL. Account bills remain separate from PnL.
6. Reject payloads with missing required fields, duplicate logical event keys, or conflicts with already committed ledger rows. Validate all records before making any write.
7. Verify detached signature and completeness attestation using an independently configured trusted source/key policy. A valid checksum or self-signed manifest is insufficient.
8. A future importer must perform inserts, reconciliation, immutable recovery attestation, and state transition in one SQLite transaction. Any error, interruption, mismatch, or failed validation must roll back all writes and preserve `HISTORY_GAP`, cursor, prior watermark, and audit history.
9. Replays must be idempotent only when the exact manifest digest and evidence digest match an already committed recovery attestation. A different payload under the same source/export identity is a hard conflict.

## Canonicalization and signature

The implementation must publish and test one canonicalization algorithm before accepting signed manifests. It must define UTF-8 encoding, object-key ordering, string escaping, number representation, and exclusion of the `signature` member. Do not rely on incidental `JSON.stringify` property insertion order as a cross-system signing contract.

The signature algorithm and accepted key IDs must come from the independently configured trust policy, not from a manifest-selected algorithm/key. Reject algorithm substitution and unknown/revoked keys.

## Required negative tests before recovery exists

- Wrong schema version, live environment, unknown stream key, malformed or regressing coverage bounds.
- Non-decimal, leading-zero, duplicate, or ascending/out-of-order bill IDs.
- Row-count mismatch, malformed hashes, evidence-byte tampering, and bill-ID digest mismatch.
- Instrument/currency mismatch and cross-stream evidence substitution.
- Missing funding type-8 traversal records and unsupported normalization subtype.
- Invalid, missing, revoked, or untrusted signature; altered canonical payload; algorithm substitution.
- Unauthenticated completeness attestation, wrong source identity, and mismatched export/account scope.
- Existing ledger duplicate with identical payload (idempotent case) and conflicting payload (hard failure).
- Simulated interruption at every write boundary; assert complete rollback including rows, cursor, state, audit, and recovery attestation.
- Database close/reopen, exact replay, changed evidence under same export ID, and concurrent duplicate recovery attempts.

## Release gate

This contract is documentation only. Before implementation is enabled, a separate Preview PR must add the parser/validator, trusted-source verification, transactional importer, immutable attestation storage, migration, and the negative tests above. CI must pass on the exact PR head. Production remains out of scope unless the user separately authorizes a release after all gates pass.

## Preview validator implementation

The repository now includes `src/okx-demo-history-recovery-evidence.js` and focused tests in `test/okx-demo-history-recovery-evidence.test.js`.

The exported `validateHistoryRecoveryEvidence({ manifest, evidenceBytes, trustedKeys, trustedSources })` function is a pure validation boundary:
- Parses the exact evidence bytes as UTF-8 JSON records and recomputes the raw-file SHA-256.
- Validates stream-specific Demo record shape, decimal bill IDs, newest-first ordering, duplicate rejection, coverage bounds, row count, and canonical bill-ID digest.
- Uses recursive lexicographic object-key ordering for the signed manifest payload, excluding only the `signature` member.
- Supports Ed25519 and RSA-SHA256 only when the algorithm, key ID, source ID, and public key match caller-supplied trusted-key policy.
- Requires a separately supplied trusted-source policy to match source ID, issuer, account scope, and stream.
- Returns `authorizedForRecovery: false` even when validation succeeds.

The trusted key/source policy must be provisioned out of band by the operator; it must never be populated from the manifest itself. The caller must also protect that policy from untrusted runtime input. The completeness statement is a signed source assertion, not mathematical proof that no source records were omitted. Independent source governance and reconciliation remain required.

This is not an importer. It does not access SQLite, write rows, change cursors, create a recovery attestation, or clear `HISTORY_GAP`. It does not prove bill IDs are contiguous (they need not be). No recovery action is authorized by this validator.

The canonicalization algorithm is now implemented and tested in code. Any external archive signer must use the exact same UTF-8 canonicalization contract; changing it requires a versioned protocol update.
