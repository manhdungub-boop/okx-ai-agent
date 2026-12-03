#!/usr/bin/env python3
"""Deterministic local paper ledger for matched Spot-long / linear Swap-short pairs.

This module performs accounting only. It has no exchange client and cannot place orders.
"""
from __future__ import annotations

import json
import math
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class LedgerError(ValueError):
    """Raised when a paper-ledger transition is invalid."""


def _number(value: Any, name: str) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError) as exc:
        raise LedgerError(f"{name} must be numeric") from exc
    if not math.isfinite(result):
        raise LedgerError(f"{name} must be finite")
    return result


def _positive(value: Any, name: str) -> float:
    result = _number(value, name)
    if result <= 0:
        raise LedgerError(f"{name} must be positive")
    return result


def _timestamp(value: str, name: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, ValueError) as exc:
        raise LedgerError(f"{name} must be an ISO-8601 timestamp") from exc
    if parsed.tzinfo is None:
        raise LedgerError(f"{name} must include a timezone")
    return parsed.astimezone(timezone.utc)


def empty_state() -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "mode": "PAPER_ONLY",
        "ordersEnabled": False,
        "positions": {},
        "settlementEventIds": [],
        "closedTrades": [],
    }


def open_position(
    state: dict[str, Any],
    candidate: dict[str, Any],
    *,
    position_id: str,
    contracts: float,
    base_quantity: float,
    notional_usdt: float,
    fee_rate: float,
    slippage_rate: float,
    opened_at: str,
) -> dict[str, Any]:
    """Record simulated fills at executable bid/ask sides plus slippage."""
    if state.get("ordersEnabled") is not False or state.get("mode") != "PAPER_ONLY":
        raise LedgerError("state is not explicitly paper-only")
    if not position_id or position_id in state["positions"]:
        raise LedgerError("position_id must be new and non-empty")
    if any(t["positionId"] == position_id for t in state["closedTrades"]):
        raise LedgerError("position_id has already been closed")
    if candidate.get("strategy") != "LONG_SPOT_SHORT_LINEAR_USDT_SWAP":
        raise LedgerError("unsupported strategy")
    if candidate.get("ordersEnabled") is not False:
        raise LedgerError("candidate is not marked no-orders")
    contracts = _positive(contracts, "contracts")
    base_quantity = _positive(base_quantity, "base_quantity")
    notional_usdt = _positive(notional_usdt, "notional_usdt")
    fee_rate = _number(fee_rate, "fee_rate")
    slippage_rate = _number(slippage_rate, "slippage_rate")
    if fee_rate < 0 or slippage_rate < 0 or fee_rate >= 0.02 or slippage_rate >= 0.02:
        raise LedgerError("fee/slippage rate outside safe paper bounds")
    opened = _timestamp(opened_at, "opened_at")
    spot_ask = _positive(candidate.get("spotAsk"), "spotAsk")
    swap_bid = _positive(candidate.get("swapBid"), "swapBid")
    contract_notional = _positive(candidate.get("contractNotionalPerContractUSDT"), "contractNotionalPerContractUSDT")
    mark_reference = _positive(candidate.get("swapMarkReference"), "swapMarkReference")
    expected_base_quantity = contracts * contract_notional / mark_reference
    if abs(expected_base_quantity - base_quantity) / expected_base_quantity > 0.01:
        raise LedgerError("base quantity does not reconcile to linear contract metadata")
    if abs(contracts * contract_notional - notional_usdt) / notional_usdt > 0.02:
        raise LedgerError("contract notional does not reconcile to target paper notional")
    spot_fill = spot_ask * (1.0 + slippage_rate)
    swap_fill = swap_bid * (1.0 - slippage_rate)
    if swap_fill <= 0:
        raise LedgerError("swap fill is not positive")
    position = {
        "positionId": position_id,
        "spotInstId": candidate["spotInstId"],
        "swapInstId": candidate["instId"],
        "strategy": candidate["strategy"],
        "contracts": contracts,
        "baseQuantity": base_quantity,
        "targetNotionalUSDT": notional_usdt,
        "contractNotionalPerContractUSDT": float(candidate["contractNotionalPerContractUSDT"]),
        "spotEntryFill": spot_fill,
        "swapEntryFill": swap_fill,
        "feeRate": fee_rate,
        "slippageRate": slippage_rate,
        "openedAt": opened.isoformat(),
        "fundingReceivedUSDT": 0.0,
        "fundingEvents": [],
        "status": "OPEN",
        "mode": "PAPER_ONLY",
        "ordersEnabled": False,
    }
    state["positions"][position_id] = position
    return position


def apply_funding_event(
    state: dict[str, Any],
    position_id: str,
    *,
    funding_rate: float,
    funding_time: str,
    mark_price: float,
) -> dict[str, Any]:
    """Apply one exchange-reported funding settlement exactly once."""
    position = state.get("positions", {}).get(position_id)
    if not position or position.get("status") != "OPEN":
        raise LedgerError("position is not open")
    rate = _number(funding_rate, "funding_rate")
    mark = _positive(mark_price, "mark_price")
    settled = _timestamp(funding_time, "funding_time")
    opened = _timestamp(position["openedAt"], "openedAt")
    if settled <= opened:
        raise LedgerError("funding settlement must occur after position entry")
    event_id = f'{position_id}:{position["swapInstId"]}:{int(settled.timestamp() * 1000)}'
    if event_id in state["settlementEventIds"]:
        return {"applied": False, "duplicate": True, "eventId": event_id, "amountUSDT": 0.0}
    # Positive funding is paid by longs and received by the short Swap leg.
    swap_notional = position["baseQuantity"] * mark
    amount = swap_notional * rate
    position["fundingReceivedUSDT"] += amount
    event = {
        "eventId": event_id,
        "fundingTime": settled.isoformat(),
        "fundingRate": rate,
        "markPrice": mark,
        "swapNotionalUSDT": swap_notional,
        "amountUSDT": amount,
    }
    position["fundingEvents"].append(event)
    state["settlementEventIds"].append(event_id)
    return {"applied": True, "duplicate": False, "eventId": event_id, "amountUSDT": amount}


def close_position(
    state: dict[str, Any],
    position_id: str,
    *,
    spot_exit_bid: float,
    swap_exit_ask: float,
    closed_at: str,
) -> dict[str, Any]:
    """Close both simulated legs and realize price PnL, funding, fees and slippage."""
    position = state.get("positions", {}).get(position_id)
    if not position or position.get("status") != "OPEN":
        raise LedgerError("position is not open")
    closed = _timestamp(closed_at, "closed_at")
    opened = _timestamp(position["openedAt"], "openedAt")
    if closed <= opened:
        raise LedgerError("closed_at must be after opened_at")
    # A settlement timestamp after the position exit cannot belong to this trade.
    # Fail closed rather than silently overstating funding PnL.
    for event in position.get("fundingEvents", []):
        settled = _timestamp(event.get("fundingTime"), "fundingTime")
        if settled > closed:
            raise LedgerError("funding settlement occurs after position close")
    spot_bid = _positive(spot_exit_bid, "spot_exit_bid")
    swap_ask = _positive(swap_exit_ask, "swap_exit_ask")
    slip = position["slippageRate"]
    spot_exit_fill = spot_bid * (1.0 - slip)
    swap_exit_fill = swap_ask * (1.0 + slip)
    qty = position["baseQuantity"]
    spot_pnl = qty * (spot_exit_fill - position["spotEntryFill"])
    swap_pnl = qty * (position["swapEntryFill"] - swap_exit_fill)
    fee_rate = position["feeRate"]
    entry_notional = qty * (position["spotEntryFill"] + position["swapEntryFill"])
    exit_notional = qty * (spot_exit_fill + swap_exit_fill)
    fees = (entry_notional + exit_notional) * fee_rate
    funding = position["fundingReceivedUSDT"]
    total = spot_pnl + swap_pnl + funding - fees
    trade = {
        "positionId": position_id,
        "spotInstId": position["spotInstId"],
        "swapInstId": position["swapInstId"],
        "openedAt": position["openedAt"],
        "closedAt": closed.isoformat(),
        "contracts": position["contracts"],
        "baseQuantity": qty,
        "spotEntryFill": position["spotEntryFill"],
        "swapEntryFill": position["swapEntryFill"],
        "spotExitFill": spot_exit_fill,
        "swapExitFill": swap_exit_fill,
        "spotPricePnlUSDT": spot_pnl,
        "swapPricePnlUSDT": swap_pnl,
        "fundingReceivedUSDT": funding,
        "feesUSDT": fees,
        "netPnlUSDT": total,
        "fundingEvents": list(position["fundingEvents"]),
        "mode": "PAPER_ONLY",
        "ordersEnabled": False,
    }
    position["status"] = "CLOSED"
    position["closedAt"] = closed.isoformat()
    position["netPnlUSDT"] = total
    state["closedTrades"].append(trade)
    return trade


def save_state_atomic(state: dict[str, Any], path: str | Path) -> None:
    """Write a complete ledger snapshot atomically; never expose partial JSON."""
    if state.get("mode") != "PAPER_ONLY" or state.get("ordersEnabled") is not False:
        raise LedgerError("refusing to persist a non-paper ledger")
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=destination.name + ".", suffix=".tmp", dir=destination.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(state, handle, indent=2, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, destination)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def load_state(path: str | Path) -> dict[str, Any]:
    """Load only a structurally consistent, explicitly paper-only ledger."""
    source = Path(path)
    if not source.exists():
        return empty_state()
    try:
        state = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise LedgerError("ledger file is unreadable or invalid JSON") from exc
    if not isinstance(state, dict):
        raise LedgerError("ledger root must be an object")
    if state.get("schemaVersion") != 1 or state.get("mode") != "PAPER_ONLY" or state.get("ordersEnabled") is not False:
        raise LedgerError("ledger schema or safety mode invalid")

    positions = state.get("positions")
    settlement_ids = state.get("settlementEventIds")
    closed_trades = state.get("closedTrades")
    if not isinstance(positions, dict) or not isinstance(settlement_ids, list) or not isinstance(closed_trades, list):
        raise LedgerError("ledger structure invalid")
    if any(not isinstance(event_id, str) or not event_id for event_id in settlement_ids):
        raise LedgerError("settlement event IDs must be non-empty strings")
    if len(set(settlement_ids)) != len(settlement_ids):
        raise LedgerError("duplicate settlement event IDs in ledger")

    observed_event_ids: list[str] = []
    closed_position_ids: set[str] = set()
    for position_id, position in positions.items():
        if not isinstance(position_id, str) or not position_id or not isinstance(position, dict):
            raise LedgerError("position entry invalid")
        if position.get("positionId") != position_id:
            raise LedgerError("position key does not match positionId")
        if position.get("mode") != "PAPER_ONLY" or position.get("ordersEnabled") is not False:
            raise LedgerError("position is not explicitly paper-only")
        if position.get("status") not in {"OPEN", "CLOSED"}:
            raise LedgerError("position status invalid")
        events = position.get("fundingEvents")
        if not isinstance(events, list):
            raise LedgerError("position fundingEvents must be a list")
        opened = _timestamp(position.get("openedAt"), "openedAt")
        quantity = _positive(position.get("baseQuantity"), "baseQuantity")
        swap_inst_id = position.get("swapInstId")
        if not isinstance(swap_inst_id, str) or not swap_inst_id:
            raise LedgerError("position swapInstId invalid")
        closed = None
        if position["status"] == "CLOSED":
            closed_position_ids.add(position_id)
            closed = _timestamp(position.get("closedAt"), "closedAt")
            if closed <= opened:
                raise LedgerError("closedAt must be after openedAt")
        event_total = 0.0
        for event in events:
            if not isinstance(event, dict):
                raise LedgerError("funding event entry invalid")
            event_id = event.get("eventId")
            if not isinstance(event_id, str) or not event_id:
                raise LedgerError("funding event ID invalid")
            observed_event_ids.append(event_id)
            settled = _timestamp(event.get("fundingTime"), "fundingTime")
            if settled <= opened or (closed is not None and settled > closed):
                raise LedgerError("funding settlement timestamp outside position lifetime")
            expected_id = f"{position_id}:{swap_inst_id}:{int(settled.timestamp() * 1000)}"
            if event_id != expected_id:
                raise LedgerError("funding event ID does not match position and settlement")
            rate = _number(event.get("fundingRate"), "fundingRate")
            mark = _positive(event.get("markPrice"), "markPrice")
            reported_notional = _positive(event.get("swapNotionalUSDT"), "swapNotionalUSDT")
            expected_notional = quantity * mark
            if not math.isclose(reported_notional, expected_notional, rel_tol=1e-9, abs_tol=1e-8):
                raise LedgerError("funding notional does not reconcile to position quantity")
            amount = _number(event.get("amountUSDT"), "funding event amount")
            if not math.isclose(amount, reported_notional * rate, rel_tol=1e-9, abs_tol=1e-8):
                raise LedgerError("funding amount does not reconcile to rate and notional")
            event_total += amount
        received = _number(position.get("fundingReceivedUSDT"), "fundingReceivedUSDT")
        if not math.isclose(event_total, received, rel_tol=1e-9, abs_tol=1e-8):
            raise LedgerError("funding event total does not reconcile to position")
        if position["status"] == "CLOSED":
            _number(position.get("netPnlUSDT"), "netPnlUSDT")

    if len(set(observed_event_ids)) != len(observed_event_ids):
        raise LedgerError("duplicate funding event attached to positions")
    if set(observed_event_ids) != set(settlement_ids):
        raise LedgerError("settlement event index does not match position events")

    closed_trade_ids: set[str] = set()
    for trade in closed_trades:
        if not isinstance(trade, dict):
            raise LedgerError("closed trade entry invalid")
        trade_id = trade.get("positionId")
        if not isinstance(trade_id, str) or trade_id in closed_trade_ids:
            raise LedgerError("closed trade position ID missing or duplicated")
        closed_trade_ids.add(trade_id)
        position = positions.get(trade_id)
        if not position or position.get("status") != "CLOSED":
            raise LedgerError("closed trade has no matching closed position")
        trade_pnl = _number(trade.get("netPnlUSDT"), "closed trade netPnlUSDT")
        position_pnl = _number(position.get("netPnlUSDT"), "position netPnlUSDT")
        if not math.isclose(trade_pnl, position_pnl, rel_tol=1e-9, abs_tol=1e-8):
            raise LedgerError("closed trade PnL does not reconcile to position")
        trade_quantity = _positive(trade.get("baseQuantity"), "closed trade baseQuantity")
        if not math.isclose(trade_quantity, _positive(position.get("baseQuantity"), "position baseQuantity"), rel_tol=1e-9, abs_tol=1e-8):
            raise LedgerError("closed trade quantity does not reconcile to position")
        if trade.get("fundingEvents") != position.get("fundingEvents"):
            raise LedgerError("closed trade funding events do not reconcile to position")
        trade_funding = _number(trade.get("fundingReceivedUSDT"), "closed trade fundingReceivedUSDT")
        position_funding = _number(position.get("fundingReceivedUSDT"), "position fundingReceivedUSDT")
        if not math.isclose(trade_funding, position_funding, rel_tol=1e-9, abs_tol=1e-8):
            raise LedgerError("closed trade funding does not reconcile to position")
        spot_entry = _positive(trade.get("spotEntryFill"), "spotEntryFill")
        swap_entry = _positive(trade.get("swapEntryFill"), "swapEntryFill")
        spot_exit = _positive(trade.get("spotExitFill"), "spotExitFill")
        swap_exit = _positive(trade.get("swapExitFill"), "swapExitFill")
        fee_rate = _number(position.get("feeRate"), "feeRate")
        if fee_rate < 0:
            raise LedgerError("feeRate cannot be negative")
        expected_fees = trade_quantity * (spot_entry + swap_entry + spot_exit + swap_exit) * fee_rate
        reported_fees = _number(trade.get("feesUSDT"), "closed trade feesUSDT")
        if not math.isclose(reported_fees, expected_fees, rel_tol=1e-9, abs_tol=1e-8):
            raise LedgerError("closed trade fees do not reconcile to fills and fee rate")
        expected_pnl = (
            trade_quantity * (spot_exit - spot_entry)
            + trade_quantity * (swap_entry - swap_exit)
            + trade_funding - reported_fees
        )
        if not math.isclose(trade_pnl, expected_pnl, rel_tol=1e-9, abs_tol=1e-8):
            raise LedgerError("closed trade PnL does not reconcile to fills, funding and fees")
        if _timestamp(trade.get("closedAt"), "closed trade closedAt") != _timestamp(position.get("closedAt"), "position closedAt"):
            raise LedgerError("closed trade close time does not reconcile to position")

    if closed_trade_ids != closed_position_ids:
        raise LedgerError("closed positions and closed trade records do not reconcile")
    return state
