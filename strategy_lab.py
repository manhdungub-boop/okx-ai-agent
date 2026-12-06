#!/usr/bin/env python3
"""Controlled, explainable OKX Spot strategy research; public data only."""
from __future__ import annotations
import argparse, json, math
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable
from agent import analyze, ema, rsi
from backtest import fetch_history_candles, run_backtest
from benchmark import buy_and_hold_benchmark
from walk_forward import chronological_windows

SignalFn = Callable[[str, list[list[str]]], Any]
BASE_COSTS = {"fee_rate": 0.001, "slippage_rate": 0.0005}
STRESS_COSTS = {"fee_rate": 0.0015, "slippage_rate": 0.0015}


def _action(action: str) -> Any:
    return SimpleNamespace(action=action)


def _features(candles: list[list[str]]) -> dict[str, Any] | None:
    if len(candles) < 60:
        return None
    try:
        closes = [float(row[4]) for row in candles]
        highs = [float(row[2]) for row in candles]
        lows = [float(row[3]) for row in candles]
        if not all(math.isfinite(x) and x > 0 for x in closes + highs + lows):
            return None
        e20, e50 = ema(closes, 20), ema(closes, 50)
        e12, e26 = ema(closes, 12), ema(closes, 26)
        if len(e20) < 2 or len(e50) < 2 or len(e12) < 2 or len(e26) < 2:
            return None
        offset = len(e12) - len(e26)
        macd = [e12[offset+i] - e26[i] for i in range(len(e26))]
        signal = ema(macd, 9)
        hist = macd[-1] - signal[-1] if signal else 0.0
        prev_hist = macd[-2] - signal[-2] if len(signal) >= 2 else 0.0
        rv = rsi(closes)
        if rv is None:
            return None
        return {"close": closes[-1], "prev_close": closes[-2], "ema20": e20[-1],
                "prev_ema20": e20[-2], "ema50": e50[-1], "ema12": e12[-1],
                "ema26": e26[-1], "hist": hist, "prev_hist": prev_hist, "rsi": rv,
                "sma20": sum(closes[-20:])/20, "closes": closes,
                "highs": highs, "lows": lows}
    except (ValueError, TypeError, IndexError, OverflowError):
        return None


def strategy_baseline(inst_id: str, candles: list[list[str]]) -> Any:
    return analyze(inst_id, candles)


def strategy_trend_pullback(inst_id: str, candles: list[list[str]]) -> Any:
    f = _features(candles)
    if not f: return None
    if f["ema20"] > f["ema50"] and f["close"] > f["ema20"] and f["prev_close"] <= f["prev_ema20"] and 45 <= f["rsi"] <= 65 and f["hist"] > 0:
        return _action("BUY")
    if f["close"] < f["ema50"] or (f["close"] < f["ema20"] and f["hist"] < 0):
        return _action("SELL")
    return _action("HOLD")


def strategy_donchian_breakout(inst_id: str, candles: list[list[str]]) -> Any:
    f = _features(candles)
    if not f or len(candles) < 70: return None
    prior_high = max(f["highs"][-21:-1])
    prior_low = min(f["lows"][-11:-1])
    if f["close"] > prior_high and f["close"] > f["ema50"]:
        return _action("BUY")
    if f["close"] < prior_low or f["close"] < f["ema20"]:
        return _action("SELL")
    return _action("HOLD")


def strategy_bollinger_mean_reversion(inst_id: str, candles: list[list[str]]) -> Any:
    f = _features(candles)
    if not f: return None
    sample = f["closes"][-20:]
    variance = sum((x - f["sma20"])**2 for x in sample) / 20
    lower = f["sma20"] - 2 * math.sqrt(variance)
    if f["close"] < lower and f["rsi"] < 30 and f["close"] > f["ema50"]:
        return _action("BUY")
    if f["close"] >= f["sma20"] or f["rsi"] >= 55:
        return _action("SELL")
    return _action("HOLD")


def strategy_macd_regime(inst_id: str, candles: list[list[str]]) -> Any:
    f = _features(candles)
    if not f: return None
    if f["prev_hist"] <= 0 < f["hist"] and f["close"] > f["ema50"] and f["ema20"] > f["ema50"]:
        return _action("BUY")
    if (f["prev_hist"] >= 0 > f["hist"]) or f["close"] < f["ema50"]:
        return _action("SELL")
    return _action("HOLD")


STRATEGIES: dict[str, SignalFn] = {
    "baseline_ema_rsi_macd": strategy_baseline,
    "trend_pullback": strategy_trend_pullback,
    "donchian_breakout": strategy_donchian_breakout,
    "bollinger_mean_reversion": strategy_bollinger_mean_reversion,
    "macd_regime_cross": strategy_macd_regime,
}


def _summary(report: dict[str, Any]) -> dict[str, Any]:
    return {k: report[k] for k in ("total_return_pct", "realized_pnl_usdt", "unrealized_pnl_usdt",
            "closed_trades", "win_rate_pct", "profit_factor", "expectancy_usdt", "max_drawdown_pct")}


def evaluate_strategy(inst_id: str, candles: list[list[str]], name: str,
                      fee_rate: float, slippage_rate: float) -> dict[str, Any]:
    signal_fn = STRATEGIES[name]
    full = run_backtest(candles, inst_id, fee_rate=fee_rate,
                        slippage_rate=slippage_rate, signal_fn=signal_fn)
    benchmark = buy_and_hold_benchmark(candles, fee_rate=fee_rate,
                                       slippage_rate=slippage_rate, start_index=60)
    periods = []
    for number, (start, end, window) in enumerate(chronological_windows(candles), 1):
        result = run_backtest(window, inst_id, fee_rate=fee_rate,
                              slippage_rate=slippage_rate, signal_fn=signal_fn)
        base = buy_and_hold_benchmark(window, fee_rate=fee_rate,
                                      slippage_rate=slippage_rate, start_index=60)
        m = _summary(result)
        m.update({"period": number, "evaluation_start_index": start,
                  "evaluation_end_index_exclusive": end,
                  "buy_and_hold_return_pct": base["return_pct"],
                  "excess_return_vs_buy_and_hold_pct": m["total_return_pct"] - base["return_pct"]})
        periods.append(m)
    mfull = _summary(full)
    mfull["buy_and_hold_return_pct"] = benchmark["return_pct"]
    mfull["excess_return_vs_buy_and_hold_pct"] = mfull["total_return_pct"] - benchmark["return_pct"]
    return {"instId": inst_id, "strategy": name, "costs": {"fee_rate_per_side": fee_rate,
            "slippage_rate_per_side": slippage_rate}, "full_period": mfull,
            "chronological_windows": periods,
            "positive_windows": sum(p["total_return_pct"] > 0 for p in periods),
            "windows_evaluated": len(periods)}


def promotion_gate(base: dict[str, Any], stress: dict[str, Any]) -> dict[str, Any]:
    b, s = base["full_period"], stress["full_period"]
    checks = {
        "at_least_30_closed_trades": b["closed_trades"] >= 30,
        "positive_net_expectancy": b["expectancy_usdt"] > 0,
        "profit_factor_at_least_1_20": isinstance(b["profit_factor"], (int, float)) and b["profit_factor"] >= 1.20,
        "max_drawdown_at_most_5_pct": b["max_drawdown_pct"] <= 5.0,
        "all_three_oos_windows_positive": base["positive_windows"] == 3,
        "beats_buy_and_hold_in_at_least_two_windows": sum(p["excess_return_vs_buy_and_hold_pct"] > 0 for p in base["chronological_windows"]) >= 2,
        "positive_expectancy_under_stressed_costs": s["expectancy_usdt"] > 0,
        "profit_factor_at_least_1_20_under_stressed_costs": isinstance(s["profit_factor"], (int, float)) and s["profit_factor"] >= 1.20,
    }
    return {"checks": checks, "passed": all(checks.values()),
            "status": "PAPER_OBSERVATION_CANDIDATE_ONLY" if all(checks.values()) else "RESEARCH_ONLY"}


def run_strategy_lab(data_by_asset: dict[str, list[list[str]]]) -> dict[str, Any]:
    results = []
    for inst_id, candles in sorted(data_by_asset.items()):
        if len(candles) < 2220:
            raise ValueError(f"{inst_id}: at least 2220 completed 1H candles required; got {len(candles)}")
        for name in STRATEGIES:
            base = evaluate_strategy(inst_id, candles, name, **BASE_COSTS)
            stress = evaluate_strategy(inst_id, candles, name, **STRESS_COSTS)
            results.append({"instId": inst_id, "strategy": name, "base_costs": base,
                            "stressed_costs": stress, "promotion_gate": promotion_gate(base, stress)})
    return {"generated_at": datetime.now(timezone.utc).isoformat(),
            "scope": "OKX_SPOT_PUBLIC_DATA_ONLY", "timeframe": "1H",
            "candidate_count": len(STRATEGIES), "assets": sorted(data_by_asset),
            "history_candles_per_asset": {k: len(v) for k, v in data_by_asset.items()},
            "selection_policy": "No parameter optimization; fixed rules; chronological out-of-sample windows; base and stressed costs; no automatic promotion.",
            "results": results,
            "safety": {"authenticated_api": False, "orders": False, "paper_only": True,
                       "auto_promote": False, "live_trading_enabled": False}}


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate fixed OKX Spot strategy candidates using public 1H candles")
    parser.add_argument("--assets", default="BTC-USDT,ETH-USDT,SOL-USDT")
    parser.add_argument("--candles", type=int, default=2220)
    parser.add_argument("--output", default="data/okx_strategy_lab.json")
    args = parser.parse_args()
    assets = [x.strip().upper() for x in args.assets.split(",") if x.strip()]
    if not assets or any(not x.endswith("-USDT") for x in assets):
        raise ValueError("Only explicit OKX Spot *-USDT instruments are supported")
    data = {asset: fetch_history_candles(asset, args.candles) for asset in assets}
    report = run_strategy_lab(data)
    path = Path(args.output); path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"assets": report["assets"], "candidate_count": report["candidate_count"],
        "evaluations": len(report["results"]),
        "paper_observation_candidates": sum(x["promotion_gate"]["passed"] for x in report["results"]),
        "research_only": sum(not x["promotion_gate"]["passed"] for x in report["results"]),
        "output": str(path), "safety": report["safety"]}, indent=2))
    return 0

if __name__ == "__main__": raise SystemExit(main())
