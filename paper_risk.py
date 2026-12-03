"""Paper portfolio daily-loss and peak-drawdown controls; no exchange execution."""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any


def _finite_number(value: Any) -> float | None:
    """Convert a numeric value safely; reject booleans, NaN and infinities."""
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def update_paper_risk_state(
    ledger: dict[str, Any],
    mark_prices: dict[str, float],
    *,
    max_daily_loss_pct: float = 2.0,
    max_drawdown_pct: float = 10.0,
    estimated_exit_cost_rate: float = 0.0014995,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Mark virtual positions and gate new entries on daily loss / peak drawdown.

    Invalid ledger values, risk limits, or position marks fail closed for new
    entries. Daily loss resets at UTC midnight; a peak drawdown halt persists
    until an operator explicitly resets it. Existing positions are not liquidated.
    """
    timestamp = now or datetime.now(timezone.utc)
    if timestamp.tzinfo is None or timestamp.utcoffset() is None:
        raise ValueError("now must be timezone-aware")
    utc_now = timestamp.astimezone(timezone.utc)
    day = utc_now.date().isoformat()

    state = ledger.setdefault("risk_state", {})
    if not isinstance(state, dict):
        state = {}
        ledger["risk_state"] = state

    daily_limit = _finite_number(max_daily_loss_pct)
    drawdown_limit = _finite_number(max_drawdown_pct)
    exit_cost_rate = _finite_number(estimated_exit_cost_rate)
    if (daily_limit is None or drawdown_limit is None or exit_cost_rate is None
            or daily_limit <= 0 or drawdown_limit <= 0
            or daily_limit > 100 or drawdown_limit > 100
            or exit_cost_rate < 0 or exit_cost_rate >= 1):
        state.update({
            "entries_allowed": False,
            "halt_reason": "INVALID_RISK_LIMIT",
            "missing_marks": [],
            "last_marked_at": utc_now.isoformat(),
        })
        return state

    positions = ledger.get("positions", {})
    cash = _finite_number(ledger.get("cash_usdt", 0.0))
    if not isinstance(positions, dict) or cash is None or cash < 0:
        state.update({
            "entries_allowed": False,
            "halt_reason": "INVALID_LEDGER",
            "missing_marks": [],
            "last_marked_at": utc_now.isoformat(),
        })
        return state

    if not isinstance(mark_prices, dict):
        state.update({
            "entries_allowed": False,
            "halt_reason": "INVALID_MARK_DATA",
            "missing_marks": [],
            "last_marked_at": utc_now.isoformat(),
        })
        return state

    missing: list[str] = []
    gross = 0.0
    invalid_ledger = False
    for inst_id, position in positions.items():
        if not isinstance(position, dict):
            invalid_ledger = True
            break
        quantity = _finite_number(position.get("quantity"))
        if quantity is None or quantity <= 0:
            invalid_ledger = True
            break
        price = _finite_number(mark_prices.get(inst_id))
        if price is None or price <= 0:
            missing.append(inst_id)
            continue
        gross += quantity * price
        if not math.isfinite(gross):
            invalid_ledger = True
            break

    if missing and not invalid_ledger:
        # Never update equity or daily/peak anchors from a partial portfolio mark.
        state.update({
            "entries_allowed": False,
            "halt_reason": "MISSING_POSITION_MARK",
            "missing_marks": missing,
            "last_marked_at": utc_now.isoformat(),
        })
        return state

    # Estimate liquidation equity after the same sell-side slippage and fee
    # convention used by the paper fill simulator.
    liquidation_value = gross * (1.0 - exit_cost_rate)
    equity = cash + liquidation_value
    if not math.isfinite(equity) or equity < 0:
        invalid_ledger = True
    if invalid_ledger:
        state.update({
            "entries_allowed": False,
            "halt_reason": "INVALID_LEDGER",
            "missing_marks": missing,
            "last_marked_at": utc_now.isoformat(),
        })
        return state

    if state.get("utc_date") != day:
        state["utc_date"] = day
        state["day_start_equity"] = equity
        state["daily_loss_halt"] = False

    day_start = _finite_number(state.get("day_start_equity", equity))
    previous_peak = _finite_number(state.get("peak_equity", equity))
    if day_start is None or day_start <= 0 or previous_peak is None or previous_peak <= 0:
        state.update({
            "entries_allowed": False,
            "halt_reason": "INVALID_RISK_STATE",
            "last_equity": equity,
            "last_marked_at": utc_now.isoformat(),
            "missing_marks": missing,
        })
        return state

    peak = max(previous_peak, equity)
    daily_pnl_pct = ((equity / day_start) - 1.0) * 100.0
    drawdown_pct = ((peak - equity) / peak) * 100.0
    if not math.isfinite(daily_pnl_pct) or not math.isfinite(drawdown_pct):
        state.update({
            "entries_allowed": False,
            "halt_reason": "INVALID_RISK_STATE",
            "last_equity": equity,
            "last_marked_at": utc_now.isoformat(),
            "missing_marks": missing,
        })
        return state

    state["peak_equity"] = peak
    if daily_pnl_pct <= -daily_limit:
        state["daily_loss_halt"] = True
    if drawdown_pct >= drawdown_limit:
        state["drawdown_halt"] = True
    state.update({
        "last_equity": equity,
        "marked_position_value": liquidation_value,
        "estimated_exit_cost_rate": exit_cost_rate,
        "last_marked_at": utc_now.isoformat(),
        "daily_pnl_pct": daily_pnl_pct,
        "peak_drawdown_pct": drawdown_pct,
        "missing_marks": missing,
    })
    state["entries_allowed"] = not (
        state.get("daily_loss_halt", False)
        or state.get("drawdown_halt", False)
        or bool(missing)
    )
    if state.get("drawdown_halt"):
        state["halt_reason"] = "MAX_PEAK_DRAWDOWN"
    elif state.get("daily_loss_halt"):
        state["halt_reason"] = "MAX_DAILY_LOSS"
    elif missing:
        state["halt_reason"] = "MISSING_POSITION_MARK"
    else:
        state["halt_reason"] = None
    return state
