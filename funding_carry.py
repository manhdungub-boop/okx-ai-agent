#!/usr/bin/env python3
"""Research-only OKX positive-funding cash-and-carry monitor. Never places orders."""
from __future__ import annotations

import argparse
import json
import statistics
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE_URL = "https://www.okx.com"
DEFAULT_INSTRUMENTS = ("BTC-USDT-SWAP", "ETH-USDT-SWAP", "SOL-USDT-SWAP")


def _get_json(path: str, params: dict[str, str]) -> dict[str, Any]:
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"{BASE_URL}{path}?{query}",
        headers={"User-Agent": "okx-paper-funding-monitor/1.0"},
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if payload.get("code") != "0":
        raise RuntimeError(f"OKX public API error for {path}: code={payload.get('code')}")
    return payload


def fetch_current_funding(inst_id: str) -> dict[str, Any]:
    payload = _get_json("/api/v5/public/funding-rate", {"instId": inst_id})
    if not payload.get("data"):
        raise RuntimeError(f"No current funding data for {inst_id}")
    return payload["data"][0]


def fetch_funding_history(inst_id: str, limit: int = 30) -> list[dict[str, Any]]:
    payload = _get_json(
        "/api/v5/public/funding-rate-history",
        {"instId": inst_id, "limit": str(min(max(limit, 10), 100))},
    )
    return payload.get("data", [])


def _rate(row: dict[str, Any]) -> float:
    value = row.get("realizedRate")
    if value in (None, ""):
        value = row.get("fundingRate")
    return float(value)


def evaluate_funding_carry(
    inst_id: str,
    current: dict[str, Any],
    history: list[dict[str, Any]],
    fee_rate_per_fill: float = 0.001,
    slippage_per_fill: float = 0.0005,
    minimum_positive_share: float = 0.70,
    holding_hours: float = 24.0,
    now_ms: int | None = None,
) -> dict[str, Any]:
    """Evaluate long spot + short linear USDT swap; signal only, never trades.

    Expected settlements are derived from the live OKX fundingTime /
    nextFundingTime schedule and the configured holding horizon. Historical
    funding is used as a conservative scenario input, not a guaranteed forecast.
    """
    import math

    def finite_float(value: Any) -> float | None:
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            return None
        return parsed if math.isfinite(parsed) else None

    def timestamp_ms(value: Any) -> int | None:
        try:
            parsed = int(value)
        except (TypeError, ValueError):
            return None
        return parsed if parsed > 0 else None

    if not math.isfinite(holding_hours) or not 0 < holding_hours <= 720:
        raise ValueError("holding_hours must be finite and between 0 and 720")
    if (not math.isfinite(fee_rate_per_fill) or fee_rate_per_fill < 0
            or not math.isfinite(slippage_per_fill) or slippage_per_fill < 0):
        raise ValueError("Fee and slippage assumptions must be finite and non-negative")

    rates = []
    for row in history:
        value = row.get("realizedRate") or row.get("fundingRate")
        parsed = finite_float(value)
        if parsed is not None:
            rates.append(parsed)

    timestamps = sorted(
        stamp for row in history
        if (stamp := timestamp_ms(row.get("fundingTime"))) is not None
    )
    intervals_hours = [
        (right - left) / 3_600_000
        for left, right in zip(timestamps, timestamps[1:])
        if right > left
    ]
    historical_interval_hours = (
        statistics.median(intervals_hours) if intervals_hours else None
    )

    current_rate = finite_float(current.get("fundingRate"))
    current_rate = current_rate if current_rate is not None else 0.0
    current_funding_time = timestamp_ms(current.get("fundingTime"))
    next_funding_time = timestamp_ms(current.get("nextFundingTime"))
    live_interval_hours = None
    if current_funding_time and next_funding_time and next_funding_time > current_funding_time:
        live_interval_hours = (
            next_funding_time - current_funding_time
        ) / 3_600_000

    # Prefer the live instrument schedule; history is only a fallback for
    # interval estimation. Never infer a future settlement from stale timestamps.
    interval_hours = live_interval_hours or historical_interval_hours
    now_ms = int(now_ms if now_ms is not None else datetime.now(timezone.utc).timestamp() * 1000)
    schedule_ok = (
        next_funding_time is not None
        and next_funding_time > now_ms
        and interval_hours is not None
        and math.isfinite(interval_hours)
        and 0.5 <= interval_hours <= 24
    )
    settlement_count = 0
    if schedule_ok:
        horizon_end_ms = now_ms + int(holding_hours * 3_600_000)
        settlement_time = next_funding_time
        while settlement_time < horizon_end_ms:
            settlement_count += 1
            settlement_time += int(interval_hours * 3_600_000)

    positive_share = (sum(rate > 0 for rate in rates) / len(rates)) if rates else 0.0
    median_rate = statistics.median(rates) if rates else 0.0

    # Both instruments have an entry and exit: four fills against one-leg notional.
    round_trip_cost_pct = 4.0 * (fee_rate_per_fill + slippage_per_fill)
    expected_funding_pct = max(0.0, median_rate) * settlement_count
    expected_net_pct = expected_funding_pct - round_trip_cost_pct
    breakeven_settlements = (
        round_trip_cost_pct / median_rate if median_rate > 0 else None
    )
    quality_ok = len(rates) >= 10 and positive_share >= minimum_positive_share
    interval_ok = schedule_ok
    cost_ok = settlement_count > 0 and expected_net_pct > 0
    current_ok = current_rate > 0
    eligible = quality_ok and interval_ok and cost_ok and current_ok

    return {
        "instId": inst_id,
        "strategy": "LONG_SPOT_SHORT_USDT_SWAP",
        "status": "PAPER_WATCH_CANDIDATE" if eligible else "NO_TRADE",
        "current_funding_rate_pct": current_rate * 100,
        "historical_median_realized_rate_pct": median_rate * 100,
        "historical_positive_share_pct": positive_share * 100,
        "history_samples": len(rates),
        "estimated_funding_interval_hours": interval_hours,
        "next_funding_time_ms": next_funding_time,
        "assumptions": {
            "fee_rate_per_fill_pct": fee_rate_per_fill * 100,
            "slippage_per_fill_pct": slippage_per_fill * 100,
            "round_trip_two_leg_cost_pct": round_trip_cost_pct * 100,
            "holding_horizon_hours": holding_hours,
            "projected_settlements": settlement_count,
            "settlement_schedule_source": (
                "OKX fundingTime/nextFundingTime"
                if live_interval_hours is not None else "historical fundingTime fallback"
            ),
        },
        "projected_funding_income_pct": expected_funding_pct * 100,
        "projected_net_after_estimated_cost_pct": expected_net_pct * 100,
        "estimated_breakeven_settlements": breakeven_settlements,
        "checks": {
            "at_least_10_history_samples": len(rates) >= 10,
            "historical_positive_share_pass": positive_share >= minimum_positive_share,
            "future_funding_schedule_valid": interval_ok,
            "at_least_one_settlement_in_holding_horizon": settlement_count > 0,
            "current_funding_positive": current_ok,
            "projected_funding_exceeds_round_trip_cost": cost_ok,
        },
        "execution_enabled": False,
        "limitations": [
            "Historical median funding is a scenario input, not a guaranteed forecast.",
            "Funding may reverse before a scheduled settlement; no income is guaranteed.",
            "Delta neutrality does not eliminate spot-swap basis, liquidity, execution, or liquidation risk.",
            "Estimated fees and slippage are assumptions; actual account tier and order-book depth may differ.",
            "Excludes market impact, taxes, borrow costs, margin requirements, and opportunity cost.",
            "Candidate is a watch signal only; no order, leverage, or account API is used.",
        ],
    }

def build_report(
    instruments: tuple[str, ...] = DEFAULT_INSTRUMENTS,
    fee_rate_per_fill: float = 0.001,
    slippage_per_fill: float = 0.0005,
) -> dict[str, Any]:
    results = []
    errors = []
    for inst_id in instruments:
        try:
            current = fetch_current_funding(inst_id)
            history = fetch_funding_history(inst_id, 30)
            results.append(evaluate_funding_carry(
                inst_id, current, history, fee_rate_per_fill, slippage_per_fill
            ))
        except Exception as exc:
            errors.append({"instId": inst_id, "error": str(exc)})
    results.sort(
        key=lambda item: item["projected_net_after_estimated_cost_pct"],
        reverse=True,
    )
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "market_data": "OKX public endpoints only",
        "universe": list(instruments),
        "candidates": results,
        "errors": errors,
        "execution_enabled": False,
        "safety": "Research and paper-watch only. No authenticated API, order placement, leverage, transfer, or withdrawal.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Research-only OKX funding carry monitor")
    parser.add_argument("--instruments", default=",".join(DEFAULT_INSTRUMENTS))
    parser.add_argument("--fee-rate", type=float, default=0.001,
                        help="Estimated fee per fill as decimal; default 0.001 (0.10%%)")
    parser.add_argument("--slippage", type=float, default=0.0005,
                        help="Estimated slippage per fill as decimal; default 0.0005 (0.05%%)")
    parser.add_argument("--output", default="data/funding_carry.json")
    args = parser.parse_args()
    instruments = tuple(item.strip().upper() for item in args.instruments.split(",") if item.strip())
    if not instruments:
        parser.error("At least one instrument is required")
    if args.fee_rate < 0 or args.slippage < 0:
        parser.error("Fee and slippage assumptions must be non-negative")
    report = build_report(instruments, args.fee_rate, args.slippage)
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "candidates": report["candidates"],
        "errors": report["errors"],
        "execution_enabled": False,
    }, indent=2))
    return 0 if not report["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
