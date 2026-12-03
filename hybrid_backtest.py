#!/usr/bin/env python3
"""Chronological, research-only hybrid Spot/Futures backtest; no exchange orders."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

from hybrid_strategy import evaluate_hybrid_signal

DEFAULT_FEE_RATE = 0.001
DEFAULT_SLIPPAGE = 0.0005
DEFAULT_MAX_HOLD_BARS = 72


def _finite(value: Any, name: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be numeric") from None
    if not math.isfinite(number):
        raise ValueError(f"{name} must be finite")
    return number


def _fill_prices(side: str, raw_entry: float, raw_exit: float, slippage: float) -> tuple[float, float]:
    if side == "LONG":
        return raw_entry * (1.0 + slippage), raw_exit * (1.0 - slippage)
    if side == "SHORT":
        return raw_entry * (1.0 - slippage), raw_exit * (1.0 + slippage)
    raise ValueError("side must be LONG or SHORT")


def _settle_trade(
    side: str,
    raw_entry: float,
    raw_exit: float,
    quantity: float,
    fee_rate: float,
    slippage: float,
    funding_rate_per_8h: float,
    held_hours: float,
) -> dict[str, float]:
    entry, exit_price = _fill_prices(side, raw_entry, raw_exit, slippage)
    entry_notional = entry * quantity
    exit_notional = exit_price * quantity
    fees = (entry_notional + exit_notional) * fee_rate
    gross = (exit_price - entry) * quantity if side == "LONG" else (entry - exit_price) * quantity
    funding = (
        funding_rate_per_8h * (held_hours / 8.0) * entry_notional
        if side == "SHORT" else 0.0
    )
    net = gross - fees + funding
    return {
        "effective_entry": entry,
        "effective_exit": exit_price,
        "gross_pnl_usdt": gross,
        "fees_usdt": fees,
        "funding_pnl_usdt": funding,
        "net_pnl_usdt": net,
    }


def _historical_short_funding_pnl(
    entry_timestamp: int,
    exit_timestamp: int,
    entry_notional: float,
    funding_events: list[dict[str, Any]],
) -> float:
    """Positive funding benefits a short; include only settlements while position is open."""
    if exit_timestamp < entry_timestamp or entry_notional < 0:
        raise ValueError("invalid funding interval or notional")
    rate_sum = 0.0
    for event in funding_events:
        timestamp = int(event["timestamp"])
        rate = _finite(event["rate"], "funding event rate")
        if entry_timestamp < timestamp <= exit_timestamp:
            rate_sum += rate
    return rate_sum * entry_notional


def run_backtest(
    candles: list[dict[str, Any]],
    initial_equity_usdt: float = 1000.0,
    fee_rate: float = DEFAULT_FEE_RATE,
    slippage: float = DEFAULT_SLIPPAGE,
    funding_rate_per_8h: float = 0.0,
    bar_hours: float = 1.0,
    max_hold_bars: int = DEFAULT_MAX_HOLD_BARS,
    funding_events: list[dict[str, Any]] | None = None,
    allowed_sides: set[str] | None = None,
) -> dict[str, Any]:
    """Signals use closed candles; entry is next candle open; same-bar stop/target resolves to stop."""
    equity = _finite(initial_equity_usdt, "initial_equity_usdt")
    fee_rate = _finite(fee_rate, "fee_rate")
    slippage = _finite(slippage, "slippage")
    funding_rate_per_8h = _finite(funding_rate_per_8h, "funding_rate_per_8h")
    bar_hours = _finite(bar_hours, "bar_hours")
    if equity <= 0 or fee_rate < 0 or not 0 <= slippage < 0.1 or bar_hours <= 0:
        raise ValueError("equity/bar_hours must be positive; fees non-negative; slippage in [0, 0.1)")
    if not isinstance(max_hold_bars, int) or max_hold_bars < 1:
        raise ValueError("max_hold_bars must be a positive integer")
    if allowed_sides is not None and (not allowed_sides or not allowed_sides <= {"LONG", "SHORT"}):
        raise ValueError("allowed_sides must be a non-empty subset of {'LONG', 'SHORT'}")
    if len(candles) < 202:
        raise ValueError("at least 202 OHLCV candles are required")
    for candle in candles:
        for field in ("open", "high", "low", "close", "volume"):
            _finite(candle[field], field)
        if float(candle["low"]) <= 0 or float(candle["high"]) < float(candle["low"]):
            raise ValueError("candle prices must be positive and high >= low")

    initial = equity
    trades: list[dict[str, Any]] = []
    equity_curve = [equity]
    peak = equity
    max_drawdown = 0.0
    next_signal_index = 199

    while next_signal_index < len(candles) - 1:
        signal = evaluate_hybrid_signal(candles[: next_signal_index + 1], equity)
        side = signal["side"]
        if side == "FLAT" or (allowed_sides is not None and side not in allowed_sides):
            next_signal_index += 1
            continue

        entry_index = next_signal_index + 1
        raw_entry = float(candles[entry_index]["open"])
        risk = signal["risk"]
        stop_distance = float(risk["stop_distance"])
        risk_budget = equity * 0.0025
        quantity = min(risk_budget / stop_distance, equity * 0.10 / raw_entry)
        if quantity <= 0 or not math.isfinite(quantity):
            next_signal_index += 1
            continue

        stop = raw_entry - stop_distance if side == "LONG" else raw_entry + stop_distance
        target = raw_entry + 2 * stop_distance if side == "LONG" else raw_entry - 2 * stop_distance
        exit_index = min(entry_index + max_hold_bars, len(candles) - 1)
        raw_exit = float(candles[exit_index]["close"])
        exit_reason = "MAX_HOLD_OR_DATA_END"

        for j in range(entry_index, exit_index + 1):
            bar = candles[j]
            low, high = float(bar["low"]), float(bar["high"])
            if side == "LONG":
                stop_hit, target_hit = low <= stop, high >= target
            else:
                stop_hit, target_hit = high >= stop, low <= target
            if stop_hit:  # conservative if both barriers occur inside one OHLC candle
                raw_exit, exit_index, exit_reason = stop, j, "STOP_LOSS"
                break
            if target_hit:
                raw_exit, exit_index, exit_reason = target, j, "TAKE_PROFIT_2R"
                break

        held_hours = max(0, exit_index - entry_index + 1) * bar_hours
        settled = _settle_trade(
            side, raw_entry, raw_exit, quantity, fee_rate, slippage,
            funding_rate_per_8h, held_hours,
        )
        if side == "SHORT" and funding_events is not None:
            try:
                entry_ts = int(candles[entry_index]["timestamp"])
                exit_ts = int(candles[exit_index]["timestamp"])
            except (KeyError, TypeError, ValueError):
                raise ValueError("timestamp is required on every candle when funding_events are supplied") from None
            event_funding = _historical_short_funding_pnl(
                entry_ts, exit_ts, settled["effective_entry"] * quantity, funding_events
            )
            settled["funding_pnl_usdt"] = event_funding
            settled["net_pnl_usdt"] = settled["gross_pnl_usdt"] - settled["fees_usdt"] + event_funding
        equity_before = equity
        equity += settled["net_pnl_usdt"]
        peak = max(peak, equity)
        drawdown = (peak - equity) / peak if peak > 0 else 1.0
        max_drawdown = max(max_drawdown, drawdown)
        equity_curve.append(equity)
        trades.append({
            "side": side,
            "strategy": signal["strategy"],
            "signal_index": next_signal_index,
            "entry_index": entry_index,
            "exit_index": exit_index,
            "exit_reason": exit_reason,
            "quantity": quantity,
            "raw_entry": raw_entry,
            "raw_exit": raw_exit,
            "held_hours": held_hours,
            "equity_before_usdt": equity_before,
            "equity_after_usdt": equity,
            **settled,
        })
        next_signal_index = exit_index + 1

    wins = [t["net_pnl_usdt"] for t in trades if t["net_pnl_usdt"] > 0]
    losses = [-t["net_pnl_usdt"] for t in trades if t["net_pnl_usdt"] < 0]
    gross_profit = sum(wins)
    gross_loss = sum(losses)
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else (
        None if gross_profit == 0 else "INF_NO_LOSSES"
    )
    return {
        "method": "closed-bar signal, next-open entry, OHLC stop/target simulation, conservative stop-first tie handling",
        "initial_equity_usdt": initial,
        "final_equity_usdt": equity,
        "net_pnl_usdt": equity - initial,
        "net_return_pct": (equity / initial - 1.0) * 100.0,
        "trade_count": len(trades),
        "win_rate_pct": (len(wins) / len(trades) * 100.0) if trades else 0.0,
        "profit_factor": profit_factor,
        "max_drawdown_pct": max_drawdown * 100.0,
        "fees_usdt": sum(t["fees_usdt"] for t in trades),
        "funding_pnl_usdt": sum(t["funding_pnl_usdt"] for t in trades),
        "assumptions": {
            "fee_rate_per_fill": fee_rate,
            "slippage_per_fill": slippage,
            "funding_rate_per_8h": funding_rate_per_8h,
            "bar_hours": bar_hours,
            "max_hold_bars": max_hold_bars,
            "funding_mode": "historical_settlement_events" if funding_events is not None else "constant_scenario_rate",
            "funding_event_count": len(funding_events) if funding_events is not None else 0,
            "risk_per_trade": 0.0025,
            "max_notional_fraction": 0.10,
            "leverage": 1,
        },
        "trades": trades,
        "equity_curve": equity_curve,
        "execution_enabled": False,
        "allowed_sides": sorted(allowed_sides) if allowed_sides is not None else ["LONG", "SHORT"],
        "limitations": [
            "Uses supplied OHLCV only; no live exchange account or order endpoints.",
            "Funding is a constant scenario input, not historical realized funding unless supplied by the analyst.",
            "OHLC candles cannot reveal intrabar path; stop is conservatively prioritized when stop and target both touch.",
            "Excludes spread, market impact, latency, partial fills, taxes and liquidation mechanics.",
            "Results are research estimates, not a profitability guarantee.",
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the hybrid Spot/Futures paper backtest")
    parser.add_argument("input", help="JSON file containing chronological OHLCV candles")
    parser.add_argument("--equity-usdt", type=float, default=1000.0)
    parser.add_argument("--funding-rate-per-8h", type=float, default=0.0)
    parser.add_argument("--bar-hours", type=float, default=1.0)
    parser.add_argument("--output", default="data/hybrid_backtest.json")
    args = parser.parse_args()
    candles = json.loads(Path(args.input).read_text(encoding="utf-8"))
    report = run_backtest(
        candles, args.equity_usdt,
        funding_rate_per_8h=args.funding_rate_per_8h,
        bar_hours=args.bar_hours,
    )
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in (
        "net_pnl_usdt", "net_return_pct", "trade_count", "win_rate_pct",
        "profit_factor", "max_drawdown_pct", "execution_enabled"
    )}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
