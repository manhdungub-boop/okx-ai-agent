"""UTC-day deduplicated paper-session accounting and release gate."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any


def record_completed_session(
    ledger: dict[str, Any],
    *,
    universe_size: int,
    expected_markets: int,
    scanned_markets: int,
    failed_markets: int,
    signal_count: int,
    now: datetime | None = None,
) -> bool:
    """Record at most one complete scan session per UTC calendar day.

    Partial scans never count. Multiple workflow pushes/scans on one UTC date
    cannot inflate the distinct-session count.
    """
    if (universe_size <= 0 or expected_markets != universe_size
            or scanned_markets != expected_markets or failed_markets):
        return False
    timestamp = now or datetime.now(timezone.utc)
    if timestamp.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    utc_timestamp = timestamp.astimezone(timezone.utc)
    session_date = utc_timestamp.date().isoformat()
    sessions = ledger.setdefault("paper_sessions", [])
    if any(item.get("session_date") == session_date and item.get("status") == "completed" for item in sessions):
        return False
    sessions.append({
        "session_date": session_date,
        "completed_at": utc_timestamp.isoformat(),
        "status": "completed",
        "universe_size": int(universe_size),
        "expected_markets": int(expected_markets),
        "scanned_markets": int(scanned_markets),
        "failed_markets": int(failed_markets),
        "signals_recorded": int(signal_count),
        "open_positions": len(ledger.get("positions", {})),
        "cash_usdt": float(ledger.get("cash_usdt", 0.0)),
    })
    return True


def paper_session_gate(ledger: dict[str, Any], required_sessions: int = 30) -> dict[str, Any]:
    """Count unique completed UTC dates; this is a paper-observation gate only."""
    if required_sessions <= 0:
        raise ValueError("required_sessions must be positive")
    dates = {
        item.get("session_date")
        for item in ledger.get("paper_sessions", [])
        if item.get("status") == "completed" and isinstance(item.get("session_date"), str)
    }
    completed = len(dates)
    return {
        "completed_sessions": completed,
        "required_sessions": required_sessions,
        "remaining_sessions": max(0, required_sessions - completed),
        "ready": completed >= required_sessions,
        "gate": "PAPER_OBSERVATION_ONLY",
    }
