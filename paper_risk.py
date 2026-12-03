"""Paper portfolio daily-loss and peak-drawdown controls; no exchange execution."""
from __future__ import annotations
from datetime import datetime, timezone
from typing import Any

def update_paper_risk_state(ledger: dict[str, Any], mark_prices: dict[str, float], *,
    max_daily_loss_pct: float = 2.0, max_drawdown_pct: float = 10.0,
    now: datetime | None = None) -> dict[str, Any]:
    """Mark virtual positions and gate new entries on daily loss / peak drawdown.

    Missing or invalid marks fail closed for new entries. Daily loss resets at UTC
    midnight; a peak drawdown halt persists until an operator explicitly resets it.
    Existing positions are not force-liquidated by this gate.
    """
    timestamp = now or datetime.now(timezone.utc)
    if timestamp.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    utc_now = timestamp.astimezone(timezone.utc)
    day = utc_now.date().isoformat()
    positions = ledger.setdefault("positions", {})
    cash = float(ledger.get("cash_usdt", 0.0))
    missing, gross = [], 0.0
    for inst_id, position in positions.items():
        price = mark_prices.get(inst_id)
        if price is None or not isinstance(price, (int, float)) or price <= 0:
            missing.append(inst_id)
            continue
        gross += float(position.get("quantity", 0.0)) * float(price)
    equity = cash + gross
    state = ledger.setdefault("risk_state", {})
    if state.get("utc_date") != day:
        state["utc_date"] = day
        state["day_start_equity"] = equity
        state["daily_loss_halt"] = False
    day_start = float(state.get("day_start_equity", equity))
    peak = max(float(state.get("peak_equity", equity)), equity)
    state["peak_equity"] = peak
    daily_pnl_pct = ((equity / day_start) - 1.0) * 100.0 if day_start > 0 else 0.0
    drawdown_pct = ((peak - equity) / peak) * 100.0 if peak > 0 else 0.0
    if daily_pnl_pct <= -abs(max_daily_loss_pct):
        state["daily_loss_halt"] = True
    if drawdown_pct >= abs(max_drawdown_pct):
        state["drawdown_halt"] = True
    state.update({
        "last_equity": equity, "last_marked_at": utc_now.isoformat(),
        "daily_pnl_pct": daily_pnl_pct, "peak_drawdown_pct": drawdown_pct,
        "missing_marks": missing,
    })
    state["entries_allowed"] = not (state.get("daily_loss_halt", False)
        or state.get("drawdown_halt", False) or bool(missing))
    if state.get("drawdown_halt"):
        state["halt_reason"] = "MAX_PEAK_DRAWDOWN"
    elif state.get("daily_loss_halt"):
        state["halt_reason"] = "MAX_DAILY_LOSS"
    elif missing:
        state["halt_reason"] = "MISSING_POSITION_MARK"
    else:
        state["halt_reason"] = None
    return state
