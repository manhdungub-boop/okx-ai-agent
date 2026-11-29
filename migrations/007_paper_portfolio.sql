CREATE TABLE IF NOT EXISTS paper_portfolio_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('fill','kill_switch_halted','kill_switch_resumed')),
  execution_id TEXT,
  occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_portfolio_events_time
  ON paper_portfolio_events(occurred_at, event_id);
CREATE TRIGGER IF NOT EXISTS paper_portfolio_events_no_update
BEFORE UPDATE ON paper_portfolio_events BEGIN
  SELECT RAISE(ABORT, 'PAPER_PORTFOLIO_EVENT_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS paper_portfolio_events_no_delete
BEFORE DELETE ON paper_portfolio_events BEGIN
  SELECT RAISE(ABORT, 'PAPER_PORTFOLIO_EVENT_IMMUTABLE');
END;
