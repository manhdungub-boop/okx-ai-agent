# Demo HISTORY_GAP Recovery Approval Preflight Implementation Plan

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add a pure, fail-closed preflight that binds signed Demo recovery evidence to the exact persisted HISTORY_GAP state and emits a deterministic approval payload without authorizing or performing recovery.

**Architecture:** Extend the existing recovery-evidence module and its test suite. The preflight reuses the cryptographic validator and compares its manifest against independently supplied account scope and persisted stream state. It performs no writes.

**Tech Stack:** Node.js ESM, node:test, node:crypto, existing SQLite ledger state shape.

**Spec:** docs/superpowers/specs/2026-11-30-demo-history-gap-recovery-design.md

## Global Constraints
- Preview only; Demo scope only.
- Fail closed on missing, stale, mismatched, or invalid evidence/state.
- No Production Worker/DNS/D1/Durable Object changes and no paid resources.
- No ledger writes, cursor changes, gap clearing, exchange API calls, or order execution.
- Trusted account scope and trusted key/source policy are supplied out of band.

## Review Focus
- An account-scope fingerprint from another Demo account must never pass.
- A different stream or stream-key namespace must never pass.
- A stale or changed high-water/cursor must never pass.
- A RUNNING or COMPLETE stream must never be treated as a recoverable gap.
- Evidence whose signature, digest, row count, or coverage is invalid must never produce an approval payload.

---

### Task 1: Evidence-to-gap binding tests

**Files:**
- Modify: test/okx-demo-history-recovery-evidence.test.js
- Modify: src/okx-demo-history-recovery-evidence.js

**Interfaces:**
- Consumes: existing validateHistoryRecoveryEvidence({ manifest, evidenceBytes, trustedKeys, trustedSources }).
- Produces: prepareHistoryRecoveryApproval(input) returning a frozen object with approvalRequired: true, authorizedForRecovery: false, and deterministic approvalPayload.

- [x] Add test binds valid signed evidence to the exact persisted Demo HISTORY_GAP state; assert exact account scope, stream, lower bound, upper bound, and stable payload.
- [x] Add tests rejecting account-scope mismatch, stream mismatch, non-gap state, stale lower bound, and cursor/upper-bound mismatch.
- [x] Run npm test -- test/okx-demo-history-recovery-evidence.test.js; expect new tests to fail because the function is not exported.
- [x] Implement the minimal pure preflight in src/okx-demo-history-recovery-evidence.js.
- [x] Run the focused test and then full npm run check && npm test; 390/390 tests pass; npm run check passes.
- [x] Commit as feat: bind Demo recovery evidence to persisted history gaps (commit eb303d3); bind approval to refresh-state revision (commit 4d997d9); bind evidence upper bound to cycle maximum (commit 2248df4).

## Deferred phase (not part of this plan)
Actual recovery writes require a separate design and plan for: shared-database ticket consumption, authenticated OIDC reviewer configuration, trusted-key/source provisioning, typed idempotent import, immutable attestation, and atomic watermark advancement. Do not implement those implicitly in this preflight.