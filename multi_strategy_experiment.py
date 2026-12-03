#!/usr/bin/env python3
"""Compare fixed-rule Spot strategy candidates on identical chronological windows."""
from __future__ import annotations
import argparse, json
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

STRATEGIES: dict[str, Callable] = {
    "baseline": None,
    "time_series_momentum": time_series_momentum_signal,
    "mean_reversion": mean_reversion_signal,
    "donchian_breakout": donchian_breakout_signal,
    "regime_router": route_signal,
}

def evaluate_all(inst_id: str, candles: list[list[str]], initial_balance: float=1000.0,
                 fee_rate: float=0.001, slippage_rate: float=0.0005,
                 allocation_pct: float=10.0) -> dict[str, Any]:
    windows=chronological_windows(candles, window_size=720, warmup=60, windows=3)
    reports={}
    for name, signal_fn in STRATEGIES.items():
        full=run_backtest(candles,inst_id,initial_balance,fee_rate,slippage_rate,allocation_pct,signal_fn=signal_fn)
        window_reports=[]
        for number,(_start,_end,window) in enumerate(windows,1):
            result=run_backtest(window,inst_id,initial_balance,fee_rate,slippage_rate,allocation_pct,signal_fn=signal_fn)
            window_reports.append({"period":number,**_metrics(result)})
        reports[name]={
            "full_period":_metrics(full),
            "chronological_windows":window_reports,
            "positive_windows":sum(x["total_return_pct"]>0 for x in window_reports),
            "execution_enabled":False,
        }
    benchmark=buy_and_hold_benchmark(candles,initial_balance,fee_rate,slippage_rate,allocation_pct,start_index=60)
    return {
        "instId":inst_id,"timeframe":"1H","history_candles":len(candles),
        "strategies":reports,"buy_and_hold_return_pct":benchmark["return_pct"],
        "cost_assumptions":{"fee_rate_per_side":fee_rate,"slippage_rate_per_side":slippage_rate,"allocation_pct":allocation_pct},
        "windows_evaluated":len(windows),
        "methodology":"Four fixed-rule strategies on identical completed 1H candles; signals at close, fills at next candle open; three consecutive 30-day windows; identical fees, slippage and 10% allocation; no parameter fitting.",
        "limitations":"Research-only single-asset simulations. No market impact, variable spread, latency, tax, survivorship correction or portfolio correlation modelling. Not a forecast and not execution authorization.",
        "execution_enabled":False,
    }

def main() -> int:
    parser=argparse.ArgumentParser(description="Compare research-only strategy candidates")
    parser.add_argument("--inst-id",default="BTC-USDT")
    parser.add_argument("--candles",type=int,default=2220)
    parser.add_argument("--initial-usdt",type=float,default=1000.0)
    parser.add_argument("--fee-rate",type=float,default=0.001)
    parser.add_argument("--slippage-rate",type=float,default=0.0005)
    parser.add_argument("--allocation-pct",type=float,default=10.0)
    parser.add_argument("--output",default="data/multi_strategy.json")
    args=parser.parse_args()
    if args.candles<2220: parser.error("--candles must be at least 2220")
    candles=fetch_history_candles(args.inst_id,args.candles)
    if len(candles)<args.candles: raise RuntimeError(f"Requested {args.candles} candles; received {len(candles)}")
    report=evaluate_all(args.inst_id,candles,args.initial_usdt,args.fee_rate,args.slippage_rate,args.allocation_pct)
    report["generated_at"]=datetime.now(timezone.utc).isoformat()
    path=Path(args.output); path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(report,indent=2),encoding="utf-8")
    print(json.dumps({"instId":args.inst_id,"strategies":report["strategies"],"buy_and_hold_return_pct":report["buy_and_hold_return_pct"],"execution_enabled":False},indent=2))
    return 0
if __name__=="__main__":
    raise SystemExit(main())
