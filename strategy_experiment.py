#!/usr/bin/env python3
"""Evaluate an isolated time-series momentum candidate against baseline and buy/hold."""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backtest import fetch_history_candles, run_backtest
from benchmark import buy_and_hold_benchmark
from walk_forward import chronological_windows
from strategies.time_series_momentum import time_series_momentum_signal


def _metrics(report: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "total_return_pct", "realized_pnl_usdt", "closed_trades",
        "win_rate_pct", "profit_factor", "expectancy_usdt", "max_drawdown_pct",
    )
    return {key: report[key] for key in keys}


def evaluate_candidate(
    inst_id: str,
    candles: list[list[str]],
    initial_balance: float = 1000.0,
    fee_rate: float = 0.001,
    slippage_rate: float = 0.0005,
    allocation_pct: float = 10.0,
) -> dict[str, Any]:
    windows = chronological_windows(candles, window_size=720, warmup=60, windows=3)
    period_results = []
    for number, (_start, _end, window) in enumerate(windows, start=1):
        baseline = run_backtest(
            window, inst_id, initial_balance, fee_rate, slippage_rate, allocation_pct
        )
        candidate = run_backtest(
            window, inst_id, initial_balance, fee_rate, slippage_rate,
            allocation_pct, signal_fn=time_series_momentum_signal,
        )
        benchmark = buy_and_hold_benchmark(
            window, initial_balance, fee_rate, slippage_rate, allocation_pct, start_index=60
        )
        period_results.append({
            "period": number,
            "baseline": _metrics(baseline),
            "candidate": _metrics(candidate),
            "buy_and_hold_return_pct": benchmark["return_pct"],
        })

    baseline_full = run_backtest(
        candles, inst_id, initial_balance, fee_rate, slippage_rate, allocation_pct
    )
    candidate_full = run_backtest(
        candles, inst_id, initial_balance, fee_rate, slippage_rate,
        allocation_pct, signal_fn=time_series_momentum_signal,
    )
    benchmark_full = buy_and_hold_benchmark(
        candles, initial_balance, fee_rate, slippage_rate, allocation_pct, start_index=60
    )
    return {
        "instId": inst_id,
        "timeframe": "1H",
        "history_candles": len(candles),
        "candidate": "EMA50 trend filter + positive 24h and 48h momentum; exit below EMA50 or negative 24h momentum",
        "parameters": {
            "ema_period": 50,
            "momentum_24h_bars": 24,
            "momentum_48h_bars": 48,
            "fee_rate_per_side": fee_rate,
            "slippage_rate_per_side": slippage_rate,
            "allocation_pct_per_entry": allocation_pct,
        },
        "full_period": {
            "baseline": _metrics(baseline_full),
            "candidate": _metrics(candidate_full),
            "buy_and_hold_return_pct": benchmark_full["return_pct"],
            "candidate_excess_vs_baseline_pct": candidate_full["total_return_pct"] - baseline_full["total_return_pct"],
            "candidate_excess_vs_buy_and_hold_pct": candidate_full["total_return_pct"] - benchmark_full["return_pct"],
        },
        "chronological_windows": period_results,
        "positive_candidate_windows": sum(
            1 for item in period_results if item["candidate"]["total_return_pct"] > 0
        ),
        "windows_evaluated": len(period_results),
        "methodology": "Three consecutive 30-day evaluation windows with fixed rules and no parameter fitting. Signals use completed 1H candles and fill at the next candle open. Fees and slippage are charged on entry and exit. Baseline and candidate use identical allocation and cost assumptions.",
        "limitations": "Research-only simulation; excludes market impact, variable spread, latency, taxes, survivorship bias and regime-specific liquidity. Results are not a forecast and do not authorize execution.",
        "execution_enabled": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate research-only time-series momentum candidate")
    parser.add_argument("--inst-id", default="BTC-USDT")
    parser.add_argument("--candles", type=int, default=2220)
    parser.add_argument("--initial-usdt", type=float, default=1000.0)
    parser.add_argument("--fee-rate", type=float, default=0.001)
    parser.add_argument("--slippage-rate", type=float, default=0.0005)
    parser.add_argument("--allocation-pct", type=float, default=10.0)
    parser.add_argument("--output", default="data/momentum_experiment.json")
    args = parser.parse_args()
    if args.candles < 2220:
        parser.error("--candles must be at least 2220 for three chronological windows")
    candles = fetch_history_candles(args.inst_id, args.candles)
    if len(candles) < args.candles:
        raise RuntimeError(f"Requested {args.candles} completed candles but OKX returned {len(candles)}")
    report = evaluate_candidate(
        args.inst_id, candles, args.initial_usdt, args.fee_rate,
        args.slippage_rate, args.allocation_pct,
    )
    report["generated_at"] = datetime.now(timezone.utc).isoformat()
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "instId": report["instId"],
        "full_period": report["full_period"],
        "windows": report["chronological_windows"],
        "positive_candidate_windows": report["positive_candidate_windows"],
        "windows_evaluated": report["windows_evaluated"],
        "execution_enabled": report["execution_enabled"],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
