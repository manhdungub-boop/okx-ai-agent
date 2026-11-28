CREATE TABLE IF NOT EXISTS approval_tickets (
  ticket_id TEXT PRIMARY KEY,
  payload_fingerprint TEXT NOT NULL CHECK (length(payload_fingerprint) = 64 AND payload_fingerprint NOT GLOB '*[^0-9a-f]*'),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  consumed_at INTEGER,
  approved_by TEXT,
  approval_idempotency_key TEXT UNIQUE,
  CHECK ((consumed_at IS NULL AND approved_by IS NULL AND approval_idempotency_key IS NULL)
      OR (consumed_at IS NOT NULL AND approved_by IS NOT NULL AND approval_idempotency_key IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS approval_audit (
  event_id TEXT PRIMARY KEY,
  ticket_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('created', 'approved', 'rejected', 'expired', 'replay')),
  occurred_at INTEGER NOT NULL,
  actor TEXT,
  payload_fingerprint TEXT,
  idempotency_key TEXT UNIQUE,
  details_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_approval_audit_ticket_time
  ON approval_audit(ticket_id, occurred_at);

CREATE TRIGGER IF NOT EXISTS approval_audit_no_update
BEFORE UPDATE ON approval_audit
BEGIN
  SELECT RAISE(ABORT, 'approval audit is append-only');
END;

CREATE TRIGGER IF NOT EXISTS approval_audit_no_delete
BEFORE DELETE ON approval_audit
BEGIN
  SELECT RAISE(ABORT, 'approval audit is append-only');
END;
