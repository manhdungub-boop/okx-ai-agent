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


CREATE TABLE IF NOT EXISTS paper_equity_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
  portfolio_event_count INTEGER NOT NULL CHECK (portfolio_event_count >= 0),
  equity_usdt REAL NOT NULL CHECK (equity_usdt >= 0),
  realized_pnl_usdt REAL NOT NULL,
  unrealized_pnl_usdt REAL NOT NULL,
  mark_source TEXT NOT NULL,
  marks_as_of INTEGER NOT NULL CHECK (marks_as_of >= 0),
  marks_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_equity_snapshots_time
  ON paper_equity_snapshots(occurred_at, snapshot_id);
CREATE TRIGGER IF NOT EXISTS paper_equity_snapshots_no_update
BEFORE UPDATE ON paper_equity_snapshots BEGIN
  SELECT RAISE(ABORT, 'PAPER_EQUITY_SNAPSHOT_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS paper_equity_snapshots_no_delete
BEFORE DELETE ON paper_equity_snapshots BEGIN
  SELECT RAISE(ABORT, 'PAPER_EQUITY_SNAPSHOT_IMMUTABLE');
END;
