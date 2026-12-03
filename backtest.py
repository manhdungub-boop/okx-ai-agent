#!/usr/bin/env python3
"""Historical, next-bar-open backtest for the OKX Spot signal strategy.

Uses public OKX candles only. It never authenticates or submits exchange orders.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from agent import MarketDataError, analyze, okx_get


def fetch_history_candles(inst_id: str, count: int = 720, bar: str = "1H") -> list[list[str]]:
    """Fetch up to count completed candles, paging backward without duplicate timestamps."""
    if count < 61:
        raise ValueError("count must be at least 61 candles for indicator warm-up")
    rows_by_ts: dict[str, list[str]] = {}
    cursor: str | None = None
    while len(rows_by_ts) < count:
        params = {"instId": inst_id, "bar": bar, "limit": str(min(100, count - len(rows_by_ts)))}
        if cursor:
            params["after"] = cursor
        page = okx_get("/api/v5/market/history-candles", params)
        if not page:
            break
        added = 0
        for row in page:
            if len(row) > 8 and row[8] == "1":
                ts = str(row[0])
                if ts not in rows_by_ts:
                    rows_by_ts[ts] = row
                    added += 1
        oldest = min(str(row[0]) for row in page)
        if cursor == oldest or added == 0:
            break
        cursor = oldest
        time.sleep(0.12)
    candles = [rows_by_ts[key] for key in sorted(rows_by_ts, key=int)]
    return candles[-count:]


def _finite_positive(value: Any, label: str) -> float:
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise ValueError(f"{label} must be a finite positive number")
    return number


def run_backtest(
    candles: list[list[str]],
    inst_id: str = "UNKNOWN-USDT",
    initial_balance: float = 1000.0,
    fee_rate: float = 0.001,
    slippage_rate: float = 0.0005,
    allocation_pct: float = 10.0,
    signal_fn: Callable[[str, list[list[str]]], Any] | None = None,
) -> dict[str, Any]:
    """Signal at candle close i is filled at candle i+1 open (no same-bar look-ahead)."""
    if len(candles) < 61:
        raise ValueError("at least 61 completed candles are required")
    initial = _finite_positive(initial_balance, "initial_balance")
    fee = float(fee_rate)
    slippage = float(slippage_rate)
    allocation = float(allocation_pct)
    if not 0 <= fee < 1 or not 0 <= slippage < 1:
        raise ValueError("fee_rate and slippage_rate must be between 0 and 1")
    if not 0 < allocation <= 100:
        raise ValueError("allocation_pct must be greater than 0 and at most 100")

    analyze_signal = signal_fn or analyze
    cash = initial
    position: dict[str, float] | None = None
    closed: list[dict[str, float | str]] = []
    equity_curve = [initial]

    for index in range(59, len(candles) - 1):
        history = candles[: index + 1]
        signal = analyze_signal(inst_id, history)
        if signal is not None:
            next_open = _finite_positive(candles[index + 1][1], "next candle open")
            if signal.action == "BUY" and position is None and cash > 0:
                budget = cash * allocation / 100.0
                fill = next_open * (1.0 + slippage)
                quantity = budget / (fill * (1.0 + fee))
                cost = quantity * fill
                entry_fee = cost * fee
                if quantity > 0 and cost + entry_fee <= cash:
                    cash -= cost + entry_fee
                    position = {
                        "quantity": quantity,
                        "entry_price": fill,
                        "entry_fee": entry_fee,
                        "entry_index": float(index + 1),
                    }
            elif signal.action == "SELL" and position is not None:
                fill = next_open * (1.0 - slippage)
                proceeds = position["quantity"] * fill
                exit_fee = proceeds * fee
                net_proceeds = proceeds - exit_fee
                invested = position["quantity"] * position["entry_price"] + position["entry_fee"]
                pnl = net_proceeds - invested
                cash += net_proceeds
                closed.append({
                    "entry_index": position["entry_index"],
                    "exit_index": float(index + 1),
                    "entry_price": position["entry_price"],
                    "exit_price": fill,
                    "quantity": position["quantity"],
                    "pnl_usdt": pnl,
                })
                position = None

        close_price = _finite_positive(candles[index + 1][4], "candle close")
        liquidation_value = cash
        if position is not None:
            liquidation_value += position["quantity"] * close_price * (1.0 - slippage) * (1.0 - fee)
        equity_curve.append(liquidation_value)

    final_close = _finite_positive(candles[-1][4], "final close")
    unrealized = 0.0
    open_position = None
    final_equity = cash
    if position is not None:
        estimated_exit = final_close * (1.0 - slippage)
        estimated_proceeds = position["quantity"] * estimated_exit * (1.0 - fee)
        invested = position["quantity"] * position["entry_price"] + position["entry_fee"]
        unrealized = estimated_proceeds - invested
        final_equity += estimated_proceeds
        open_position = {
            "quantity": position["quantity"],
            "entry_price": position["entry_price"],
            "mark_price": final_close,
            "estimated_unrealized_pnl_usdt": unrealized,
        }
    if equity_curve[-1] != final_equity:
        equity_curve.append(final_equity)

    pnls = [float(trade["pnl_usdt"]) for trade in closed]
    wins = [pnl for pnl in pnls if pnl > 0]
    losses = [pnl for pnl in pnls if pnl < 0]
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    peak = equity_curve[0]
    max_drawdown = 0.0
    for equity in equity_curve:
        peak = max(peak, equity)
        if peak > 0:
            max_drawdown = max(max_drawdown, (peak - equity) / peak)

    return {
        "instId": inst_id,
        "timeframe": "1H",
        "execution_model": "signal_at_close_filled_at_next_bar_open",
        "candles": len(candles),
        "initial_balance_usdt": initial,
        "final_equity_usdt": final_equity,
        "total_return_pct": (final_equity / initial - 1.0) * 100.0,
        "realized_pnl_usdt": sum(pnls),
        "unrealized_pnl_usdt": unrealized,
        "closed_trades": len(closed),
        "win_rate_pct": (len(wins) / len(closed) * 100.0) if closed else 0.0,
        "profit_factor": (gross_profit / gross_loss) if gross_loss > 0 else (None if not wins else "infinite"),
        "expectancy_usdt": (sum(pnls) / len(pnls)) if pnls else 0.0,
        "max_drawdown_pct": max_drawdown * 100.0,
        "fees_and_slippage": {"fee_rate": fee, "slippage_rate": slippage, "allocation_pct": allocation},
        "open_position": open_position,
        "trades": closed,
        "disclaimer": "Historical simulation only; excludes market impact and does not predict future results.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Backtest OKX Spot signals using public historical 1H candles")
    parser.add_argument("--inst-id", default="BTC-USDT")
    parser.add_argument("--candles", type=int, default=720)
    parser.add_argument("--initial-usdt", type=float, default=1000.0)
    parser.add_argument("--fee-rate", type=float, default=0.001)
    parser.add_argument("--slippage-rate", type=float, default=0.0005)
    parser.add_argument("--allocation-pct", type=float, default=10.0)
    parser.add_argument("--output", default="data/backtest_report.json")
    args = parser.parse_args()

    candles = fetch_history_candles(args.inst_id, args.candles)
    if len(candles) < 61:
        raise MarketDataError(f"Only {len(candles)} completed candles returned; at least 61 required")
    report = run_backtest(candles, args.inst_id, args.initial_usdt, args.fee_rate, args.slippage_rate, args.allocation_pct)
    report["generated_at"] = datetime.now(timezone.utc).isoformat()
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    summary = {key: report[key] for key in (
        "instId", "candles", "final_equity_usdt", "total_return_pct", "realized_pnl_usdt",
        "unrealized_pnl_usdt", "closed_trades", "win_rate_pct", "profit_factor",
        "expectancy_usdt", "max_drawdown_pct", "open_position"
    )}
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
