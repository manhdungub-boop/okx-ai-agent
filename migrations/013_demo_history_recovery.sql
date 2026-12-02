CREATE TABLE IF NOT EXISTS demo_history_recovery_approval_tickets (
  ticket_id TEXT PRIMARY KEY CHECK (length(ticket_id) BETWEEN 16 AND 128),
  payload_fingerprint TEXT NOT NULL CHECK (length(payload_fingerprint)=64 AND payload_fingerprint NOT GLOB '*[^0-9a-f]*'),
  issued_approval_idempotency_key TEXT NOT NULL UNIQUE CHECK (length(issued_approval_idempotency_key) BETWEEN 16 AND 128),
  expected_state_json TEXT NOT NULL,
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  approved_at INTEGER,
  approved_by TEXT,
  approval_idempotency_key TEXT UNIQUE,
  consumed_at INTEGER,
  CHECK ((approved_at IS NULL AND approved_by IS NULL AND approval_idempotency_key IS NULL)
      OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND approval_idempotency_key IS NOT NULL)),
  CHECK (consumed_at IS NULL OR approved_at IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS demo_history_recovery_approval_audit (
  event_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('created','approved','consumed','replay')),
  occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
  actor TEXT,
  payload_fingerprint TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS demo_history_recovery_attestations (
  attestation_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL UNIQUE,
  stream_key TEXT NOT NULL,
  account_scope TEXT NOT NULL,
  payload_fingerprint TEXT NOT NULL CHECK (length(payload_fingerprint)=64 AND payload_fingerprint NOT GLOB '*[^0-9a-f]*'),
  evidence_sha256 TEXT NOT NULL CHECK (length(evidence_sha256)=64 AND evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
  from_bill_id_exclusive TEXT NOT NULL,
  to_bill_id_inclusive TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count > 0),
  reviewer_subject TEXT NOT NULL,
  committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
  idempotency_key TEXT NOT NULL UNIQUE
);
CREATE TRIGGER IF NOT EXISTS demo_history_recovery_approval_audit_no_update
BEFORE UPDATE ON demo_history_recovery_approval_audit
BEGIN SELECT RAISE(ABORT,'recovery approval audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS demo_history_recovery_approval_audit_no_delete
BEFORE DELETE ON demo_history_recovery_approval_audit
BEGIN SELECT RAISE(ABORT,'recovery approval audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS demo_history_recovery_attestations_no_update
BEFORE UPDATE ON demo_history_recovery_attestations
BEGIN SELECT RAISE(ABORT,'recovery attestations are immutable'); END;
CREATE TRIGGER IF NOT EXISTS demo_history_recovery_attestations_no_delete
BEFORE DELETE ON demo_history_recovery_attestations
BEGIN SELECT RAISE(ABORT,'recovery attestations are immutable'); END;
