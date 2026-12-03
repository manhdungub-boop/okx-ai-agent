#!/usr/bin/env python3
"""Chronological stability checks over multiple historical windows.

This is evaluation, not parameter fitting: no thresholds are optimized.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backtest import fetch_history_candles, run_backtest
from benchmark import buy_and_hold_benchmark


def chronological_windows(
    candles: list[list[str]], window_size: int = 720, warmup: int = 60, windows: int = 3
) -> list[tuple[int, int, list[list[str]]]]:
    if window_size <= warmup or warmup < 1 or windows < 1:
        raise ValueError("window_size must exceed warmup; warmup and windows must be positive")
    required = windows * window_size + warmup
    if len(candles) < required:
        raise ValueError(f"need at least {required} candles for {windows} chronological windows")
    result = []
    for index in range(windows):
        start = index * window_size
        end = start + window_size + warmup
        result.append((start + warmup, end, candles[start:end]))
    return result


def evaluate_asset(
    inst_id: str, candles: list[list[str]], initial_balance: float = 1000.0,
    fee_rate: float = 0.001, slippage_rate: float = 0.0005, allocation_pct: float = 10.0,
) -> dict[str, Any]:
    windows = chronological_windows(candles)
    period_results = []
    for number, (start, end, window) in enumerate(windows, start=1):
        report = run_backtest(window, inst_id, initial_balance, fee_rate, slippage_rate, allocation_pct)
        benchmark = buy_and_hold_benchmark(
            window, initial_balance, fee_rate, slippage_rate, allocation_pct, start_index=60
        )
        period_results.append({
            "period": number,
            "evaluation_candle_start_index": start,
            "evaluation_candle_end_index_exclusive": end,
            "return_pct": report["total_return_pct"],
            "realized_pnl_usdt": report["realized_pnl_usdt"],
            "closed_trades": report["closed_trades"],
            "win_rate_pct": report["win_rate_pct"],
            "profit_factor": report["profit_factor"],
            "expectancy_usdt": report["expectancy_usdt"],
            "max_drawdown_pct": report["max_drawdown_pct"],
            "buy_and_hold": benchmark,
            "excess_return_vs_buy_and_hold_pct": report["total_return_pct"] - benchmark["return_pct"],
        })
    full = run_backtest(candles, inst_id, initial_balance, fee_rate, slippage_rate, allocation_pct)
    full_benchmark = buy_and_hold_benchmark(
        candles, initial_balance, fee_rate, slippage_rate, allocation_pct, start_index=60
    )
    return {
        "instId": inst_id,
        "timeframe": "1H",
        "history_candles": len(candles),
        "history_days_approx": round(len(candles) / 24, 1),
        "full_period": {
            "return_pct": full["total_return_pct"],
            "realized_pnl_usdt": full["realized_pnl_usdt"],
            "closed_trades": full["closed_trades"],
            "win_rate_pct": full["win_rate_pct"],
            "profit_factor": full["profit_factor"],
            "expectancy_usdt": full["expectancy_usdt"],
            "max_drawdown_pct": full["max_drawdown_pct"],
            "buy_and_hold": full_benchmark,
            "excess_return_vs_buy_and_hold_pct": full["total_return_pct"] - full_benchmark["return_pct"],
        },
        "chronological_windows": period_results,
        "positive_windows": sum(1 for item in period_results if item["return_pct"] > 0),
        "windows_evaluated": len(period_results),
        "cost_assumptions": {
            "fee_rate_per_side": fee_rate,
            "slippage_rate_per_side": slippage_rate,
            "allocation_pct_per_entry": allocation_pct,
        },
        "methodology": "Three consecutive 30-day evaluation windows; each has 60 immediately preceding candles for indicator warm-up; signals at close, fills at next candle open; no parameter optimization. Buy-and-hold benchmark uses the same 10% allocation and fee/slippage assumptions, entering at the first evaluation candle open and liquidating at the final close.",
        "limitations": "Single-asset simulation; excludes market impact, variable spread, taxes, survivorship bias and execution latency. Adjacent windows share warm-up candles only. Buy-and-hold is a simple baseline, not a risk-matched portfolio.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="OKX Spot chronological stability evaluation")
    parser.add_argument("--inst-id", default="BTC-USDT")
    parser.add_argument("--candles", type=int, default=2220)
    parser.add_argument("--initial-usdt", type=float, default=1000.0)
    parser.add_argument("--fee-rate", type=float, default=0.001)
    parser.add_argument("--slippage-rate", type=float, default=0.0005)
    parser.add_argument("--allocation-pct", type=float, default=10.0)
    parser.add_argument("--output", default="data/walkforward_report.json")
    args = parser.parse_args()
    if args.candles < 2220:
        parser.error("--candles must be at least 2220 for three 30-day windows and warm-up")
    candles = fetch_history_candles(args.inst_id, args.candles)
    if len(candles) < args.candles:
        raise RuntimeError(f"Requested {args.candles} completed candles but OKX returned {len(candles)}")
    report = evaluate_asset(args.inst_id, candles, args.initial_usdt, args.fee_rate, args.slippage_rate, args.allocation_pct)
    report["generated_at"] = datetime.now(timezone.utc).isoformat()
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "instId": report["instId"],
        "history_days_approx": report["history_days_approx"],
        "full_period": report["full_period"],
        "windows": report["chronological_windows"],
        "positive_windows": report["positive_windows"],
        "windows_evaluated": report["windows_evaluated"],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
