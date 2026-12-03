#!/usr/bin/env python3
"""Compare fixed-rule Spot candidates on twelve chronological 30-day windows."""
from __future__ import annotations
import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from backtest import fetch_history_candles, run_backtest
from benchmark import buy_and_hold_benchmark
from walk_forward import chronological_windows
from strategy_experiment import _metrics
from strategies.time_series_momentum import time_series_momentum_signal
from strategies.mean_reversion import mean_reversion_signal
from strategies.donchian_breakout import donchian_breakout_signal
from strategy_router import route_signal

EVALUATION_WINDOWS = 12
WINDOW_CANDLES = 720
WARMUP_CANDLES = 60
MINIMUM_CANDLES = EVALUATION_WINDOWS * WINDOW_CANDLES + WARMUP_CANDLES
STRATEGIES: dict[str, Callable | None] = {
    "baseline": None,
    "time_series_momentum": time_series_momentum_signal,
    "mean_reversion": mean_reversion_signal,
    "donchian_breakout": donchian_breakout_signal,
    "regime_router": route_signal,
}

def evaluate_all(inst_id: str, candles: list[list[str]], initial_balance: float = 1000.0,
                 fee_rate: float = 0.001, slippage_rate: float = 0.0005,
                 allocation_pct: float = 10.0) -> dict[str, Any]:
    """Evaluate isolated windows, then compound their net returns sequentially."""
    windows = chronological_windows(candles, window_size=WINDOW_CANDLES,
                                    warmup=WARMUP_CANDLES, windows=EVALUATION_WINDOWS)
    reports = {}
    for name, signal_fn in STRATEGIES.items():
        window_reports = []
        for number, (_start, _end, window) in enumerate(windows, 1):
            result = run_backtest(window, inst_id, initial_balance, fee_rate,
                                  slippage_rate, allocation_pct, signal_fn=signal_fn)
            window_reports.append({"period": number, **_metrics(result)})
        compounded_equity = initial_balance
        for item in window_reports:
            compounded_equity *= 1.0 + item["total_return_pct"] / 100.0
        reports[name] = {
            "compounded_window_return_pct": (compounded_equity / initial_balance - 1.0) * 100.0,
            "total_closed_trades": sum(item["closed_trades"] for item in window_reports),
            "positive_windows": sum(item["total_return_pct"] > 0 for item in window_reports),
            "worst_window_max_drawdown_pct": max(item["max_drawdown_pct"] for item in window_reports),
            "chronological_windows": window_reports,
            "execution_enabled": False,
        }
    benchmark = buy_and_hold_benchmark(candles, initial_balance, fee_rate,
                                       slippage_rate, allocation_pct,
                                       start_index=WARMUP_CANDLES)
    return {
        "instId": inst_id, "timeframe": "1H", "history_candles": len(candles),
        "history_days_approx": round(len(candles) / 24, 1),
        "strategies": reports, "buy_and_hold_return_pct": benchmark["return_pct"],
        "cost_assumptions": {"fee_rate_per_side": fee_rate,
                             "slippage_rate_per_side": slippage_rate,
                             "allocation_pct": allocation_pct},
        "windows_evaluated": len(windows),
        "methodology": ("Five fixed-rule candidates on identical completed 1H candles; 12 consecutive "
                        "30-day windows with 60 preceding warm-up candles; signals at close, fills at "
                        "next candle open; each window is liquidated at its end and net returns are "
                        "compounded sequentially. Identical costs and allocation; no parameter fitting."),
        "limitations": ("Compounding assumes account equity rolls forward after each 30-day window; "
                        "positions do not carry across boundaries. Worst-window drawdown is not annual "
                        "portfolio drawdown. Single-asset simulation excludes market impact, variable "
                        "spread, latency, taxes, survivorship correction and portfolio correlation. "
                        "Windows are not independent samples. No execution authorization."),
        "execution_enabled": False,
    }

def main() -> int:
    parser = argparse.ArgumentParser(description="Compare research-only strategy candidates")
    parser.add_argument("--inst-id", default="BTC-USDT")
    parser.add_argument("--candles", type=int, default=8760)
    parser.add_argument("--initial-usdt", type=float, default=1000.0)
    parser.add_argument("--fee-rate", type=float, default=0.001)
    parser.add_argument("--slippage-rate", type=float, default=0.0005)
    parser.add_argument("--allocation-pct", type=float, default=10.0)
    parser.add_argument("--output", default="data/multi_strategy.json")
    args = parser.parse_args()
    if args.candles < MINIMUM_CANDLES:
        parser.error(f"--candles must be at least {MINIMUM_CANDLES} for twelve 30-day windows and warm-up")
    candles = fetch_history_candles(args.inst_id, args.candles)
    if len(candles) < args.candles:
        raise RuntimeError(f"Requested {args.candles} candles; received {len(candles)}")
    report = evaluate_all(args.inst_id, candles, args.initial_usdt, args.fee_rate,
                          args.slippage_rate, args.allocation_pct)
    report["generated_at"] = datetime.now(timezone.utc).isoformat()
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"instId": args.inst_id, "history_days_approx": report["history_days_approx"],
                      "strategies": report["strategies"],
                      "buy_and_hold_return_pct": report["buy_and_hold_return_pct"],
                      "windows_evaluated": report["windows_evaluated"],
                      "execution_enabled": False}, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
