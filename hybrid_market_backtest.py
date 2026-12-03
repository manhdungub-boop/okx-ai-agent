#!/usr/bin/env python3
"""Fetch public OKX OHLCV history and run hybrid Spot/Futures paper backtests."""
from __future__ import annotations

import argparse
import json
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from hybrid_backtest import run_backtest

BASE_URL = "https://www.okx.com"
BAR_HOURS = {"1H": 1.0, "2H": 2.0, "4H": 4.0, "6H": 6.0, "12H": 12.0, "1D": 24.0, "1Dutc": 24.0, "1W": 168.0}
ALLOWED_BARS = set(BAR_HOURS)


def parse_candle(row: list[Any]) -> dict[str, Any]:
    if len(row) < 9:
        raise ValueError("OKX candle row must contain at least 9 fields")
    return {
        "timestamp": int(row[0]),
        "open": float(row[1]),
        "high": float(row[2]),
        "low": float(row[3]),
        "close": float(row[4]),
        "volume": float(row[5]),
        "confirm": str(row[8]),
    }


def _request_candles(inst_id: str, bar: str, limit: int, after: str | None) -> list[list[Any]]:
    params = {"instId": inst_id, "bar": bar, "limit": str(min(limit, 300))}
    if after is not None:
        params["after"] = after
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"{BASE_URL}/api/v5/market/history-candles?{query}",
        headers={"User-Agent": "okx-hybrid-paper-research/1.0"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if payload.get("code") != "0":
        raise RuntimeError(f"OKX public candles API error: code={payload.get('code')}")
    return payload.get("data", [])


def fetch_completed_candles(inst_id: str, bar: str = "4H", limit: int = 900) -> list[dict[str, Any]]:
    """Paginate public historical candles; discard the currently forming candle."""
    if bar not in ALLOWED_BARS:
        raise ValueError(f"bar must be one of {sorted(ALLOWED_BARS)}")
    if not 202 <= limit <= 3000:
        raise ValueError("limit must be between 202 and 3000")
    collected: dict[int, dict[str, Any]] = {}
    cursor = None
    previous_oldest = None
    for page in range((limit + 299) // 300 + 1):
        batch = _request_candles(inst_id, bar, min(300, limit - len(collected)), cursor)
        if not batch:
            break
        parsed = [parse_candle(row) for row in batch]
        for candle in parsed:
            if candle["confirm"] == "1":
                collected[candle["timestamp"]] = candle
        oldest = min(c["timestamp"] for c in parsed)
        if previous_oldest is not None and oldest >= previous_oldest:
            break
        previous_oldest = oldest
        cursor = str(oldest)
        if len(batch) < 2 or len(collected) >= limit:
            break
        time.sleep(0.12)
    candles = [collected[key] for key in sorted(collected)]
    candles = candles[-limit:]
    if len(candles) < 202:
        raise RuntimeError(f"{inst_id}: only {len(candles)} completed candles; at least 202 required")
    return candles


def fetch_funding_events(inst_id: str, limit: int = 600) -> list[dict[str, Any]]:
    """Fetch realized OKX perpetual funding settlements using public endpoints only."""
    swap_id = inst_id.replace("-USDT", "-USDT-SWAP")
    events: dict[int, dict[str, Any]] = {}
    cursor = None
    previous_oldest = None
    for _ in range((limit + 99) // 100 + 1):
        params = {"instId": swap_id, "limit": str(min(100, limit - len(events)))}
        if cursor is not None:
            params["after"] = cursor
        query = urllib.parse.urlencode(params)
        request = urllib.request.Request(
            f"{BASE_URL}/api/v5/public/funding-rate-history?{query}",
            headers={"User-Agent": "okx-hybrid-paper-research/1.0"},
        )
        with urllib.request.urlopen(request, timeout=20) as response:
            payload = json.loads(response.read().decode("utf-8"))
        if payload.get("code") != "0":
            raise RuntimeError(f"OKX public funding history error: code={payload.get('code')}")
        rows = payload.get("data", [])
        if not rows:
            break
        parsed = []
        for row in rows:
            stamp = int(row["fundingTime"])
            raw_rate = row.get("realizedRate") or row.get("fundingRate")
            if raw_rate in (None, ""):
                continue
            parsed.append({"timestamp": stamp, "rate": float(raw_rate)})
        for event in parsed:
            events[event["timestamp"]] = event
        oldest = min(int(row["fundingTime"]) for row in rows)
        if previous_oldest is not None and oldest >= previous_oldest:
            break
        previous_oldest = oldest
        cursor = str(oldest)
        if len(rows) < 2 or len(events) >= limit:
            break
        time.sleep(0.12)
    return [events[key] for key in sorted(events)]


def build_market_report(inst_id: str, bar: str, limit: int, equity: float) -> dict[str, Any]:
    raw_candles = fetch_completed_candles(inst_id, bar, limit)
    funding_events = fetch_funding_events(inst_id, min(600, limit))
    if not funding_events:
        raise RuntimeError(f"{inst_id}: no realized funding events returned; refusing an uncosted Futures backtest")

    # OKX funding-history retention can be shorter than the OHLCV history.
    # Restrict the evaluated interval to the overlap, retaining 200 warm-up bars.
    funding_start = funding_events[0]["timestamp"]
    funding_end = funding_events[-1]["timestamp"]
    first_covered = next(
        (i for i, candle in enumerate(raw_candles) if candle["timestamp"] >= funding_start),
        None,
    )
    last_covered = max(
        (i for i, candle in enumerate(raw_candles) if candle["timestamp"] <= funding_end),
        default=-1,
    )
    if first_covered is None or last_covered < first_covered or first_covered < 200:
        raise RuntimeError(f"{inst_id}: insufficient OHLCV/funding-history overlap for a valid backtest")
    evaluation_candles = raw_candles[first_covered - 200:last_covered + 1]
    if len(evaluation_candles) < 202:
        raise RuntimeError(f"{inst_id}: insufficient candles inside realized-funding coverage")
    evaluation_funding = [
        event for event in funding_events
        if evaluation_candles[200]["timestamp"] < event["timestamp"] <= evaluation_candles[-1]["timestamp"]
    ]

    backtest = run_backtest(
        evaluation_candles, initial_equity_usdt=equity, bar_hours=BAR_HOURS[bar],
        funding_events=evaluation_funding,
    )
    warmup = 200
    test_count = len(evaluation_candles) - warmup
    chunk = test_count // 3
    walk_forward = []
    for window in range(3):
        start = warmup + window * chunk
        end = len(evaluation_candles) if window == 2 else warmup + (window + 1) * chunk
        window_candles = evaluation_candles[start - warmup:end]
        start_ts, end_ts = window_candles[0]["timestamp"], window_candles[-1]["timestamp"]
        window_funding = [
            event for event in evaluation_funding
            if window_candles[warmup]["timestamp"] < event["timestamp"] <= end_ts
        ]
        evaluation = run_backtest(
            window_candles, initial_equity_usdt=equity, bar_hours=BAR_HOURS[bar],
            funding_events=window_funding,
        )
        walk_forward.append({
            "window": window + 1,
            "test_start_utc": datetime.fromtimestamp(evaluation_candles[start]["timestamp"] / 1000, timezone.utc).isoformat(),
            "test_end_utc": datetime.fromtimestamp(evaluation_candles[end - 1]["timestamp"] / 1000, timezone.utc).isoformat(),
            "test_candles": end - start,
            "funding_events": len(window_funding),
            "net_pnl_usdt": evaluation["net_pnl_usdt"],
            "net_return_pct": evaluation["net_return_pct"],
            "trade_count": evaluation["trade_count"],
            "profit_factor": evaluation["profit_factor"],
            "max_drawdown_pct": evaluation["max_drawdown_pct"],
        })
    gate = (
        backtest["trade_count"] >= 30
        and backtest["net_pnl_usdt"] > 0
        and isinstance(backtest["profit_factor"], (int, float))
        and backtest["profit_factor"] > 1.0
        and backtest["max_drawdown_pct"] <= 5.0
    )
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "instrument": inst_id,
        "bar": bar,
        "raw_completed_candles": len(raw_candles),
        "evaluated_candles_in_funding_overlap": len(evaluation_candles),
        "warmup_candles": warmup,
        "funding_history_events_available": len(funding_events),
        "funding_coverage_start_utc": datetime.fromtimestamp(funding_start / 1000, timezone.utc).isoformat(),
        "funding_coverage_end_utc": datetime.fromtimestamp(funding_end / 1000, timezone.utc).isoformat(),
        "first_candle_utc": datetime.fromtimestamp(evaluation_candles[0]["timestamp"] / 1000, timezone.utc).isoformat(),
        "last_candle_utc": datetime.fromtimestamp(evaluation_candles[-1]["timestamp"] / 1000, timezone.utc).isoformat(),
        "source": "OKX public market/history-candles and public funding-rate-history endpoints only",
        "backtest": backtest,
        "walk_forward_no_tuning": walk_forward,
        "research_gate": {
            "minimum_30_trades": backtest["trade_count"] >= 30,
            "positive_net_after_fees_slippage_and_realized_funding": backtest["net_pnl_usdt"] > 0,
            "profit_factor_above_1": isinstance(backtest["profit_factor"], (int, float)) and backtest["profit_factor"] > 1.0,
            "max_drawdown_at_most_5_pct": backtest["max_drawdown_pct"] <= 5.0,
            "all_walk_forward_windows_positive": all(row["net_pnl_usdt"] > 0 for row in walk_forward),
            "promotion_candidate": gate and all(row["net_pnl_usdt"] > 0 for row in walk_forward),
        },
        "execution_enabled": False,
        "limitations": [
            "The evaluation period is restricted to the overlap of OHLCV and available realized funding history; older candles are used only for indicator warm-up.",
            "Funding history endpoint retention may vary; reported start/end timestamps define the actual evaluated coverage.",
            "Uses OHLC bars and conservative stop-first handling when stop and target both touch in one candle.",
            "Does not include variable spread, market impact, partial fills, latency, taxes or liquidation mechanics.",
            "Passing the research gate is not a guarantee of future profits or authorization for live trading.",
        ],
    }

def main() -> int:
    parser = argparse.ArgumentParser(description="Run public OKX hybrid Spot/Futures paper backtest")
    parser.add_argument("--instrument", default="BTC-USDT")
    parser.add_argument("--bar", default="4H")
    parser.add_argument("--limit", type=int, default=900)
    parser.add_argument("--equity-usdt", type=float, default=1000.0)
    parser.add_argument("--output", default="data/hybrid_market_backtest.json")
    args = parser.parse_args()
    report = build_market_report(args.instrument, args.bar, args.limit, args.equity_usdt)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "instrument": report["instrument"],
        "raw_completed_candles": report["raw_completed_candles"],
        "evaluated_candles": report["evaluated_candles_in_funding_overlap"],
        "net_pnl_usdt": report["backtest"]["net_pnl_usdt"],
        "net_return_pct": report["backtest"]["net_return_pct"],
        "trade_count": report["backtest"]["trade_count"],
        "profit_factor": report["backtest"]["profit_factor"],
        "max_drawdown_pct": report["backtest"]["max_drawdown_pct"],
        "promotion_candidate": report["research_gate"]["promotion_candidate"],
        "execution_enabled": False,
        "output": str(output),
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
