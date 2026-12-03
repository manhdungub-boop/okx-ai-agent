"""Deterministic, event-driven hybrid paper portfolio engine; no exchange client or orders."""
from __future__ import annotations
import math
from collections import defaultdict
from typing import Any

RISK_PER_TRADE = 0.0025
MAX_NOTIONAL_FRACTION = 0.10
MAX_OPEN_POSITIONS = 2
DAILY_LOSS_STOP = 0.01
WEEKLY_LOSS_STOP = 0.03
FEE_RATE = 0.001
SLIPPAGE = 0.0005

def _num(value: Any, name: str) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be numeric") from None
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    return result

def _timestamp(value: Any, name: str) -> int:
    number = _num(value, name)
    if not number.is_integer():
        raise ValueError(f"{name} must be an integer timestamp in milliseconds")
    return int(number)

def _validate_candles(rows: list[dict[str, Any]], inst: str) -> None:
    if not isinstance(rows, list) or len(rows) < 2:
        raise ValueError(f"{inst}: at least two candles required")
    previous = None
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError(f"{inst}: each candle must be an object")
        required = ("timestamp", "open", "high", "low", "close", "volume")
        if any(key not in row for key in required):
            raise ValueError(f"{inst}: candle is missing a required field")
        ts = _timestamp(row["timestamp"], f"{inst}.timestamp")
        if previous is not None and ts <= previous:
            raise ValueError(f"{inst}: timestamps must be strictly increasing")
        previous = ts
        o,h,l,c,v = (_num(row[k], f"{inst}.{k}") for k in ("open","high","low","close","volume"))
        if min(o,h,l,c) <= 0 or v < 0 or h < max(o,c,l) or l > min(o,c,h):
            raise ValueError(f"{inst}: malformed OHLCV candle")

def _validate_funding_events(events_by_instrument: Any, instruments: set[str]) -> dict[str, list[dict[str, Any]]]:
    if events_by_instrument is None:
        return {}
    if not isinstance(events_by_instrument, dict):
        raise ValueError("funding_events must be an object keyed by instrument")
    validated: dict[str, list[dict[str, Any]]] = {}
    for inst, events in events_by_instrument.items():
        if inst not in instruments:
            raise ValueError(f"{inst}: funding instrument has no matching candle series")
        if not isinstance(events, list):
            raise ValueError(f"{inst}: funding events must be a list")
        seen: set[int] = set()
        clean = []
        for event in events:
            if not isinstance(event, dict) or "timestamp" not in event or "rate" not in event:
                raise ValueError(f"{inst}: each funding event needs timestamp and rate")
            ts = _timestamp(event["timestamp"], f"{inst}.funding.timestamp")
            rate = _num(event["rate"], f"{inst}.funding.rate")
            if ts in seen:
                raise ValueError(f"{inst}: duplicate funding timestamp")
            seen.add(ts)
            clean.append({"timestamp": ts, "rate": rate})
        validated[inst] = sorted(clean, key=lambda event: event["timestamp"])
    return validated

def _marked_equity(equity: float, positions: dict[str, dict[str, Any]], candles: dict[str, list[dict[str, Any]]], index: int, slippage: float, fee_rate: float, adverse: bool = False) -> tuple[float, float]:
    """Return equity including open-position PnL and its unrealized component.

    Entry fees and settled funding are already reflected in cash equity. The
    estimated exit fee is deducted here to avoid overstating liquidation value.
    """
    unrealized = 0.0
    for inst, pos in positions.items():
        if pos["entry_timestamp"] > int(candles[inst][index]["timestamp"]):
            continue
        row = candles[inst][index]
        if adverse:
            mark = float(row["low"]) if pos["side"] == "LONG" else float(row["high"])
        else:
            mark = float(row["close"])
        liquidation_fill = mark * (1 - slippage if pos["side"] == "LONG" else 1 + slippage)
        gross = ((liquidation_fill - pos["entry_fill"]) if pos["side"] == "LONG"
                 else (pos["entry_fill"] - liquidation_fill)) * pos["quantity"]
        estimated_exit_fee = abs(liquidation_fill * pos["quantity"]) * fee_rate
        unrealized += gross - estimated_exit_fee
    return equity + unrealized, unrealized

def run_paper_portfolio(
    candles_by_instrument: dict[str, list[dict[str, Any]]],
    signals_by_instrument: dict[str, dict[int, dict[str, Any]]],
    funding_events_by_instrument: dict[str, list[dict[str, Any]]] | None = None,
    initial_equity_usdt: float = 1000.0,
    fee_rate: float = FEE_RATE,
    slippage: float = SLIPPAGE,
) -> dict[str, Any]:
    """Signals are indexed to completed candles; entries occur at the next candle open."""
    equity0 = _num(initial_equity_usdt, "initial_equity_usdt")
    fee_rate, slippage = _num(fee_rate, "fee_rate"), _num(slippage, "slippage")
    if equity0 <= 0 or fee_rate < 0 or not 0 <= slippage < 0.1:
        raise ValueError("invalid equity, fee rate, or slippage")
    if not candles_by_instrument:
        raise ValueError("at least one instrument is required")
    for inst, rows in candles_by_instrument.items():
        _validate_candles(rows, inst)
    funding_events_by_instrument = _validate_funding_events(
        funding_events_by_instrument, set(candles_by_instrument)
    )
    # Shared portfolio clock: reject asynchronous data rather than inventing cross-market state.
    clocks = [[_timestamp(r["timestamp"], f"{inst}.timestamp") for r in rows]
              for inst, rows in candles_by_instrument.items()]
    if any(clock != clocks[0] for clock in clocks[1:]):
        raise ValueError("all instruments must have identical candle timestamps")
    insts = list(candles_by_instrument)
    clock = clocks[0]
    equity = equity0
    positions: dict[str, dict[str, Any]] = {}
    ledger: list[dict[str, Any]] = []
    equity_curve = [{"timestamp": clock[0], "equity_usdt": equity}]
    peak = equity
    max_dd = 0.0
    day_anchor = week_anchor = equity
    active_day = active_week = None
    blocked_day = blocked_week = False
    funding_index = defaultdict(int)
    funding = {k: sorted(v, key=lambda x: int(x["timestamp"])) for k,v in funding_events_by_instrument.items()}
    for i, ts in enumerate(clock):
        from datetime import datetime, timezone
        dt = datetime.fromtimestamp(ts / 1000, timezone.utc)
        day_key = dt.strftime("%Y-%m-%d")
        iso = dt.isocalendar()
        week_key = f"{iso.year}-W{iso.week:02d}"
        # At a UTC boundary, anchor risk to the previous completed candle's
        # close-marked portfolio equity, not cash alone. This prevents an
        # existing unrealized PnL from being incorrectly charged to the new day/week.
        boundary_equity = equity
        if i > 0 and positions:
            boundary_equity, _ = _marked_equity(
                equity, positions, candles_by_instrument, i-1, slippage, fee_rate, adverse=False
            )
        if day_key != active_day:
            active_day, day_anchor, blocked_day = day_key, boundary_equity, False
        if week_key != active_week:
            active_week, week_anchor, blocked_week = week_key, boundary_equity, False
        # Do not trigger loss stops from cash equity alone: open-position
        # unrealized PnL can offset (or amplify) cash movements. The adverse
        # marked-equity check below is the single authoritative stop decision.

        # Apply actual funding settlements only while a position is open.
        for inst, pos in list(positions.items()):
            events = funding.get(inst, [])
            j = funding_index[inst]
            while j < len(events) and int(events[j]["timestamp"]) <= ts:
                event = events[j]
                rate = _num(event["rate"], "funding rate")
                event_ts = int(event["timestamp"])
                if pos["entry_timestamp"] < event_ts <= ts:
                    notional = pos["quantity"] * _num(candles_by_instrument[inst][i]["close"], "funding mark")
                    cashflow = (-rate if pos["side"] == "LONG" else rate) * notional
                    pos["funding_pnl_usdt"] += cashflow
                    equity += cashflow
                    ledger.append({"type":"FUNDING","timestamp":event_ts,"instrument":inst,"side":pos["side"],
                                   "rate":rate,"cashflow_usdt":cashflow})
                j += 1
            funding_index[inst] = j

        # Conservative stop-first intrabar handling; positions opened on the previous bar are active.
        for inst, pos in list(positions.items()):
            row = candles_by_instrument[inst][i]
            high, low = float(row["high"]), float(row["low"])
            if pos["side"] == "LONG":
                stop_hit, target_hit = low <= pos["stop"], high >= pos["target"]
            else:
                stop_hit, target_hit = high >= pos["stop"], low <= pos["target"]
            if stop_hit or target_hit or i == len(clock)-1:
                raw_exit = pos["stop"] if stop_hit else pos["target"] if target_hit else float(row["close"])
                reason = "STOP_LOSS" if stop_hit else "TAKE_PROFIT_2R" if target_hit else "END_OF_DATA"
                fill = raw_exit * (1 - slippage if pos["side"] == "LONG" else 1 + slippage)
                exit_notional = fill * pos["quantity"]
                fee = exit_notional * fee_rate
                gross = ((fill - pos["entry_fill"]) if pos["side"] == "LONG" else (pos["entry_fill"] - fill)) * pos["quantity"]
                net = gross - pos["entry_fee"] - fee + pos["funding_pnl_usdt"]
                equity += gross - fee
                ledger.append({"type":"EXIT","timestamp":ts,"instrument":inst,"side":pos["side"],"quantity":pos["quantity"],
                               "fill_price":fill,"reason":reason,"gross_pnl_usdt":gross,"exit_fee_usdt":fee,
                               "entry_fee_usdt":pos["entry_fee"],"funding_pnl_usdt":pos["funding_pnl_usdt"],"net_pnl_usdt":net,"equity_usdt":equity})
                del positions[inst]

        # Mark open positions before evaluating daily/weekly entry stops.
        # The adverse OHLC mark is conservative; it is not a claim that the
        # whole portfolio could have liquidated at one simultaneous price.
        risk_equity, _ = _marked_equity(equity, positions, candles_by_instrument, i,
                                        slippage, fee_rate, adverse=True)
        if risk_equity <= day_anchor * (1 - DAILY_LOSS_STOP):
            blocked_day = True
        if risk_equity <= week_anchor * (1 - WEEKLY_LOSS_STOP):
            blocked_week = True

        # Process signals only after closing positions for this bar; entry is next bar open.
        if i < len(clock)-1 and not blocked_day and not blocked_week:
            for inst in insts:
                signal = signals_by_instrument.get(inst, {}).get(i)
                if not signal or inst in positions or len(positions) >= MAX_OPEN_POSITIONS:
                    continue
                side = signal.get("side")
                if side not in ("LONG","SHORT"):
                    continue
                stop_distance = _num(signal.get("stop_distance"), "stop_distance")
                if stop_distance <= 0:
                    ledger.append({"type":"SKIP","timestamp":ts,"instrument":inst,"reason":"INVALID_STOP_DISTANCE"})
                    continue
                entry_row = candles_by_instrument[inst][i+1]
                raw_entry = float(entry_row["open"])
                entry_fill = raw_entry * (1 + slippage if side == "LONG" else 1 - slippage)
                risk_budget = equity * RISK_PER_TRADE
                stop_price = raw_entry - stop_distance if side == "LONG" else raw_entry + stop_distance
                # Size against a conservative stop-out including both-side slippage and fees.
                stop_exit_fill = stop_price * (1 - slippage if side == "LONG" else 1 + slippage)
                entry_cost_per_unit = entry_fill * fee_rate
                exit_cost_per_unit = stop_exit_fill * fee_rate
                adverse_price_loss = (entry_fill - stop_exit_fill) if side == "LONG" else (stop_exit_fill - entry_fill)
                risk_per_unit = adverse_price_loss + entry_cost_per_unit + exit_cost_per_unit
                if risk_per_unit <= 0:
                    ledger.append({"type":"SKIP","timestamp":ts,"instrument":inst,"reason":"INVALID_EFFECTIVE_RISK"})
                    continue
                quantity = min(risk_budget / risk_per_unit, equity * MAX_NOTIONAL_FRACTION / entry_fill)
                if quantity <= 0 or not math.isfinite(quantity):
                    ledger.append({"type":"SKIP","timestamp":ts,"instrument":inst,"reason":"INVALID_SIZE"})
                    continue
                entry_fee = entry_fill * quantity * fee_rate
                equity -= entry_fee
                stop = raw_entry - stop_distance if side == "LONG" else raw_entry + stop_distance
                target = raw_entry + 2*stop_distance if side == "LONG" else raw_entry - 2*stop_distance
                positions[inst] = {"side":side,"quantity":quantity,"entry_fill":entry_fill,"entry_timestamp":int(entry_row["timestamp"]),
                                   "stop":stop,"target":target,"funding_pnl_usdt":0.0,"entry_fee":entry_fee,
                                   "strategy":str(signal.get("strategy","UNSPECIFIED"))}
                ledger.append({"type":"ENTRY","timestamp":int(entry_row["timestamp"]),"signal_timestamp":ts,"instrument":inst,
                               "side":side,"strategy":positions[inst]["strategy"],"quantity":quantity,
                               "fill_price":entry_fill,"stop":stop,"target":target,"entry_fee_usdt":entry_fee,
                               "risk_budget_usdt":risk_budget,"notional_usdt":entry_fill*quantity})
        marked_equity, unrealized_pnl = _marked_equity(
            equity, positions, candles_by_instrument, i, slippage, fee_rate, adverse=False
        )
        adverse_equity, _ = _marked_equity(
            equity, positions, candles_by_instrument, i, slippage, fee_rate, adverse=True
        )
        peak = max(peak, marked_equity)
        max_dd = max(max_dd, (peak-adverse_equity)/peak if peak > 0 else 1.0)
        equity_curve.append({"timestamp":ts,"equity_usdt":equity,
                             "marked_equity_usdt":marked_equity,
                             "unrealized_pnl_usdt":unrealized_pnl,
                             "adverse_equity_usdt":adverse_equity})
    exits = [x for x in ledger if x["type"] == "EXIT"]
    wins = sum(x["net_pnl_usdt"] for x in exits if x["net_pnl_usdt"] > 0)
    losses = -sum(x["net_pnl_usdt"] for x in exits if x["net_pnl_usdt"] < 0)
    report = {
        "mode":"HYBRID_PAPER_PORTFOLIO_ONLY","initial_equity_usdt":equity0,"final_equity_usdt":equity,
        "net_pnl_usdt":equity-equity0,"net_return_pct":(equity/equity0-1)*100,
        "closed_trades":len(exits),"win_rate_pct":sum(x["net_pnl_usdt"]>0 for x in exits)/len(exits)*100 if exits else 0,
        "profit_factor":wins/losses if losses else ("INF_NO_LOSSES" if wins else None),
        "max_drawdown_pct":max_dd*100,"open_positions_at_end":len(positions),
        "equity_valuation":"cash equity plus close-marked unrealized PnL; drawdown uses adverse OHLC mark and estimated exit fee",
        "daily_weekly_loss_stops":"block new entries using adverse marked equity; do not force-liquidate open positions",
        "fees_usdt":sum(x.get("entry_fee_usdt",0)+x.get("exit_fee_usdt",0) for x in ledger),
        "funding_pnl_usdt":sum(x.get("cashflow_usdt",0) for x in ledger if x["type"]=="FUNDING"),
        "risk_policy":{"risk_per_trade_pct":0.25,"max_notional_pct":10,"max_open_positions":2,
                       "daily_loss_stop_pct":1,"weekly_loss_stop_pct":3,"leverage":1},
        "ledger":ledger,"equity_curve":equity_curve,"execution_enabled":False,"orders_submitted":0,
        "account_api_used":False,"withdrawals_enabled":False,
        "limitations":["Paper fills use OHLC prices with fixed slippage and fees; no order book, latency, partial fills or market impact.",
                       "Funding is applied at supplied settlement timestamps; absent events are not inferred.",
                       "Intrabar stop-first is conservative but OHLC cannot reconstruct price path.",
                       "This engine does not call OKX, read credentials, or submit Demo/Live orders."]
    }
    return report
