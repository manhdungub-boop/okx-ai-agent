#!/usr/bin/env python3
"""Separate full-history Spot and funding-covered Futures research backtests.

This tool uses public OKX market data only. It never reads account data or places orders.
Spot is evaluated over all completed candles; Futures is restricted to the realized
funding-history overlap and fails closed when that overlap is too short.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from hybrid_backtest import run_backtest
from hybrid_market_backtest import (
    BAR_HOURS,
    fetch_completed_candles,
    fetch_funding_events,
)

WARMUP_CANDLES = 200
WINDOWS = 3


def _summary(report: dict[str, Any]) -> dict[str, Any]:
    return {
        "net_pnl_usdt": report["net_pnl_usdt"],
        "net_return_pct": report["net_return_pct"],
        "trade_count": report["trade_count"],
        "win_rate_pct": report["win_rate_pct"],
        "profit_factor": report["profit_factor"],
        "max_drawdown_pct": report["max_drawdown_pct"],
        "fees_usdt": report["fees_usdt"],
        "funding_pnl_usdt": report["funding_pnl_usdt"],
        "execution_enabled": report["execution_enabled"],
        "allowed_sides": report["allowed_sides"],
    }


def _walk_forward(
    candles: list[dict[str, Any]],
    *,
    side: str,
    equity: float,
    bar_hours: float,
    funding_events: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    test_count = len(candles) - WARMUP_CANDLES
    chunk = test_count // WINDOWS
    if chunk < 2:
        raise RuntimeError("Insufficient evaluation candles for three chronological windows")
    results = []
    for index in range(WINDOWS):
        start = WARMUP_CANDLES + index * chunk
        end = len(candles) if index == WINDOWS - 1 else WARMUP_CANDLES + (index + 1) * chunk
        window = candles[start - WARMUP_CANDLES:end]
        scoped_funding = None
        if side == "SHORT":
            start_ts = int(candles[start]["timestamp"])
            end_ts = int(candles[end - 1]["timestamp"])
            scoped_funding = [
                event for event in (funding_events or [])
                if start_ts < int(event["timestamp"]) <= end_ts
            ]
        report = run_backtest(
            window,
            initial_equity_usdt=equity,
            bar_hours=bar_hours,
            allowed_sides={side},
            funding_events=scoped_funding,
        )
        results.append({
            "window": index + 1,
            "evaluation_candles": end - start,
            "start_timestamp": int(candles[start]["timestamp"]),
            "end_timestamp": int(candles[end - 1]["timestamp"]),
            **_summary(report),
        })
    return results


def evaluate_asset(
    inst_id: str,
    bar: str = "4H",
    limit: int = 900,
    equity: float = 1000.0,
    fee_rate: float = 0.001,
    slippage: float = 0.0005,
) -> dict[str, Any]:
    candles = fetch_completed_candles(inst_id, bar, limit)
    # Spot does not require Futures funding history: use the entire completed OHLCV range.
    spot = run_backtest(
        candles,
        initial_equity_usdt=equity,
        fee_rate=fee_rate,
        slippage=slippage,
        bar_hours=BAR_HOURS[bar],
        allowed_sides={"LONG"},
    )
    spot_windows = _walk_forward(
        candles, side="LONG", equity=equity, bar_hours=BAR_HOURS[bar]
    )

    # Futures must use realized settlement events and only the overlapping OHLCV interval.
    funding = fetch_funding_events(inst_id, min(600, limit))
    if not funding:
        raise RuntimeError(f"{inst_id}: no realized funding events; refusing uncosted Futures results")
    funding_start = int(funding[0]["timestamp"])
    funding_end = int(funding[-1]["timestamp"])
    first = next((i for i, row in enumerate(candles) if int(row["timestamp"]) >= funding_start), None)
    last = max(
        (i for i, row in enumerate(candles) if int(row["timestamp"]) <= funding_end),
        default=-1,
    )
    if first is None or first < WARMUP_CANDLES or last <= first:
        raise RuntimeError(f"{inst_id}: insufficient OHLCV/funding overlap with {WARMUP_CANDLES} warm-up candles")
    futures_candles = candles[first - WARMUP_CANDLES:last + 1]
    futures_funding = [
        event for event in funding
        if int(futures_candles[WARMUP_CANDLES]["timestamp"]) < int(event["timestamp"])
        <= int(futures_candles[-1]["timestamp"])
    ]
    if len(futures_candles) < WARMUP_CANDLES + 6:
        raise RuntimeError(f"{inst_id}: insufficient Futures evaluation candles after warm-up")
    futures = run_backtest(
        futures_candles,
        initial_equity_usdt=equity,
        fee_rate=fee_rate,
        slippage=slippage,
        bar_hours=BAR_HOURS[bar],
        allowed_sides={"SHORT"},
        funding_events=futures_funding,
    )
    futures_windows = _walk_forward(
        futures_candles,
        side="SHORT",
        equity=equity,
        bar_hours=BAR_HOURS[bar],
        funding_events=futures_funding,
    )
    return {
        "instId": inst_id,
        "bar": bar,
        "source": "OKX public completed OHLCV and realized funding history",
        "spot": {
            "history_candles": len(candles),
            "history_start": int(candles[0]["timestamp"]),
            "history_end": int(candles[-1]["timestamp"]),
            "full_period": _summary(spot),
            "walk_forward": spot_windows,
            "positive_windows": sum(row["net_return_pct"] > 0 for row in spot_windows),
        },
        "futures_short": {
            "history_candles_including_warmup": len(futures_candles),
            "evaluation_candles": len(futures_candles) - WARMUP_CANDLES,
            "funding_events": len(futures_funding),
            "history_start": int(futures_candles[0]["timestamp"]),
            "history_end": int(futures_candles[-1]["timestamp"]),
            "full_period": _summary(futures),
            "walk_forward": futures_windows,
            "positive_windows": sum(row["net_return_pct"] > 0 for row in futures_windows),
            "funding_mode": futures["assumptions"]["funding_mode"],
        },
        "cost_assumptions": {
            "fee_rate_per_fill": fee_rate,
            "slippage_per_fill": slippage,
            "spot_funding": "not applicable",
            "futures_funding": "historical realized settlements only",
        },
        "limitations": [
            "Spot and Futures reports are separate single-strategy simulations, not a combined capital-constrained portfolio.",
            "Walk-forward windows reset to the configured initial equity and are not compounded across windows.",
            "OHLC data cannot reveal intrabar path; stop is conservatively prioritized when both barriers touch.",
            "Excludes spread, market impact, latency, partial fills, taxes and liquidation mechanics.",
            "Historical results do not establish future profitability.",
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Separate Spot and Futures walk-forward research")
    parser.add_argument("--instruments", default="BTC-USDT,ETH-USDT,SOL-USDT")
    parser.add_argument("--bar", choices=sorted(BAR_HOURS), default="4H")
    parser.add_argument("--candles", type=int, default=900)
    parser.add_argument("--equity-usdt", type=float, default=1000.0)
    parser.add_argument("--fee-rate", type=float, default=0.001)
    parser.add_argument("--slippage", type=float, default=0.0005)
    parser.add_argument("--output", default="data/separated_spot_futures_report.json")
    args = parser.parse_args()
    if args.candles < 220:
        parser.error("--candles must be at least 220")
    reports = []
    for inst_id in [item.strip().upper() for item in args.instruments.split(",") if item.strip()]:
        reports.append(evaluate_asset(
            inst_id, args.bar, args.candles, args.equity_usdt, args.fee_rate, args.slippage
        ))
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "method": "separate Spot Long full-history and Futures Short realized-funding-overlap evaluations",
        "execution_enabled": False,
        "reports": reports,
    }
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(json.dumps({
        "execution_enabled": False,
        "assets": [{
            "instId": row["instId"],
            "spot": row["spot"]["full_period"],
            "futures_short": row["futures_short"]["full_period"],
        } for row in reports],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
