#!/usr/bin/env python3
"""Read-only OKX funding holding-horizon sensitivity; never places orders."""
from __future__ import annotations

import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from funding_carry import (
    evaluate_funding_carry,
    fetch_current_funding,
    fetch_funding_history,
)
from funding_universe import discover_funding_universe

DEFAULT_HORIZONS_HOURS = (24.0, 72.0, 168.0)


def evaluate_horizons(
    inst_id: str,
    current: dict[str, Any],
    history: list[dict[str, Any]],
    horizons_hours: tuple[float, ...] = DEFAULT_HORIZONS_HOURS,
    fee_rate_per_fill: float = 0.001,
    slippage_per_fill: float = 0.0005,
    now_ms: int | None = None,
) -> list[dict[str, Any]]:
    """Compare funding carry at fixed horizons using the live settlement schedule."""
    if not isinstance(horizons_hours, (tuple, list)) or not horizons_hours:
        raise ValueError("horizons_hours must be a non-empty tuple or list")
    seen: set[float] = set()
    results = []
    for raw_horizon in horizons_hours:
        if isinstance(raw_horizon, bool):
            raise ValueError("horizons must be unique finite values between 0 and 720")
        try:
            horizon = float(raw_horizon)
        except (TypeError, ValueError):
            raise ValueError("horizons must be unique finite values between 0 and 720")
        if not math.isfinite(horizon) or not 0 < horizon <= 720 or horizon in seen:
            raise ValueError("horizons must be unique finite values between 0 and 720")
        seen.add(horizon)
        result = evaluate_funding_carry(
            inst_id,
            current,
            history,
            fee_rate_per_fill=fee_rate_per_fill,
            slippage_per_fill=slippage_per_fill,
            holding_hours=horizon,
            now_ms=now_ms,
        )
        results.append(
            {
                "holding_horizon_hours": horizon,
                "projected_settlements": result["assumptions"]["projected_settlements"],
                "historical_median_realized_rate_pct": result[
                    "historical_median_realized_rate_pct"
                ],
                "historical_positive_share_pct": result[
                    "historical_positive_share_pct"
                ],
                "projected_funding_income_pct": result[
                    "projected_funding_income_pct"
                ],
                "round_trip_cost_pct": result["assumptions"][
                    "round_trip_two_leg_cost_pct"
                ],
                "projected_net_after_estimated_cost_pct": result[
                    "projected_net_after_estimated_cost_pct"
                ],
                "funding_checks": result["checks"],
                "status": result["status"],
                "execution_enabled": False,
            }
        )
    return results


def build_report(
    instruments: tuple[str, ...],
    horizons_hours: tuple[float, ...] = DEFAULT_HORIZONS_HOURS,
) -> dict[str, Any]:
    rows, errors = [], []
    for inst_id in instruments:
        try:
            current = fetch_current_funding(inst_id)
            history = fetch_funding_history(inst_id, 30)
            rows.append(
                {
                    "instId": inst_id,
                    "horizons": evaluate_horizons(
                        inst_id, current, history, horizons_hours
                    ),
                }
            )
        except Exception as exc:
            errors.append({"instId": inst_id, "error": str(exc)})
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": "OKX public funding endpoints only",
        "method": (
            "Historical median funding scenario multiplied by future settlements "
            "counted from live funding schedule; one-time entry/exit costs charged "
            "once per horizon"
        ),
        "instruments": list(instruments),
        "horizons_hours": list(horizons_hours),
        "results": rows,
        "errors": errors,
        "execution_enabled": False,
        "limitations": [
            "Historical median is a scenario input, not a forecast or guaranteed funding rate.",
            "Funding can reverse before any future settlement.",
            "This sensitivity excludes changing basis, market impact, margin, liquidation, taxes, borrow costs and opportunity cost.",
            "No account endpoints, credentials, order placement, leverage, transfers or withdrawals are used.",
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Read-only OKX funding horizon sensitivity"
    )
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--output", default="data/funding_horizon_sensitivity.json")
    args = parser.parse_args()
    if not 1 <= args.limit <= 100:
        parser.error("--limit must be between 1 and 100")
    instruments = tuple(discover_funding_universe(limit=args.limit))
    report = build_report(instruments)
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                "instrument_count": len(instruments),
                "horizons_hours": report["horizons_hours"],
                "candidate_count": sum(
                    1
                    for row in report["results"]
                    for horizon in row["horizons"]
                    if horizon["status"] == "PAPER_WATCH_CANDIDATE"
                ),
                "error_count": len(report["errors"]),
                "output": str(path),
                "execution_enabled": False,
            },
            indent=2,
        )
    )
    return 0 if not report["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
