#!/usr/bin/env python3
"""Collect public OKX funding forecasts and realized settlements for Paper research."""
from __future__ import annotations

import argparse
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from funding_agent import okx_get

DEFAULT_INSTRUMENTS = ("BTC-USDT-SWAP", "ETH-USDT-SWAP", "SOL-USDT-SWAP")


def _finite(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def normalize_history_rows(inst_id: str, rows: list[dict[str, Any]], collected_at: str) -> list[dict[str, Any]]:
    """Normalize public funding history without treating forecasts as realized values."""
    normalized: list[dict[str, Any]] = []
    for row in rows:
        if row.get("instId") not in (None, inst_id):
            continue
        try:
            funding_time_ms = int(row.get("fundingTime"))
        except (TypeError, ValueError):
            continue
        reported_rate = _finite(row.get("fundingRate"))
        realized = _finite(row.get("realizedRate"))
        method = row.get("method")
        # Only next_period is an archived forward estimate. current_period is
        # the rate associated with the settlement cycle and must not be scored
        # as a forecast against realizedRate.
        forecast = reported_rate if method == "next_period" else None
        if reported_rate is None and realized is None:
            continue
        normalized.append({
            "schemaVersion": 1,
            "instId": inst_id,
            "fundingTimeMs": funding_time_ms,
            "fundingTime": datetime.fromtimestamp(funding_time_ms / 1000, timezone.utc).isoformat(),
            "reportedFundingRate": reported_rate,
            "forecastFundingRate": forecast,
            "realizedFundingRate": realized,
            "formulaType": row.get("formulaType"),
            "method": method,
            "collectedAt": collected_at,
            "source": "OKX_PUBLIC_FUNDING_RATE_HISTORY",
            "mode": "RESEARCH_PAPER_ONLY",
            "ordersEnabled": False,
        })
    normalized.sort(key=lambda item: item["fundingTimeMs"])
    return normalized


def fetch_funding_history(
    inst_id: str,
    *,
    getter: Callable[..., list[dict[str, Any]]] = okx_get,
    limit: int = 400,
    collected_at: str | None = None,
) -> list[dict[str, Any]]:
    if not inst_id.endswith("-USDT-SWAP"):
        raise ValueError("Only USDT-settled perpetual swaps are supported by this collector")
    if not 1 <= limit <= 400:
        raise ValueError("limit must be between 1 and 400")
    rows = getter("/api/v5/public/funding-rate-history", {"instId": inst_id, "limit": str(limit)})
    timestamp = collected_at or datetime.now(timezone.utc).isoformat()
    return normalize_history_rows(inst_id, rows, timestamp)


def append_unique_jsonl(path: str | Path, records: list[dict[str, Any]]) -> int:
    """Append unseen instrument/settlement keys; never rewrite existing observations."""
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    existing: set[tuple[str, int]] = set()
    if destination.exists():
        with destination.open("r", encoding="utf-8") as handle:
            for line in handle:
                if not line.strip():
                    continue
                item = json.loads(line)
                existing.add((str(item["instId"]), int(item["fundingTimeMs"])))
    added = 0
    with destination.open("a", encoding="utf-8") as handle:
        for item in records:
            key = (str(item["instId"]), int(item["fundingTimeMs"]))
            if key in existing:
                continue
            handle.write(json.dumps(item, sort_keys=True, separators=(",", ":")) + "\n")
            existing.add(key)
            added += 1
        handle.flush()
    return added


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect OKX public funding forecast/realized history")
    parser.add_argument("--instruments", default=",".join(DEFAULT_INSTRUMENTS))
    parser.add_argument("--limit", type=int, default=400)
    parser.add_argument("--output", default="data/funding_history.jsonl")
    args = parser.parse_args()
    instruments = [item.strip().upper() for item in args.instruments.split(",") if item.strip()]
    if not instruments:
        parser.error("at least one instrument is required")
    total = 0
    for index, inst_id in enumerate(instruments):
        records = fetch_funding_history(inst_id, limit=args.limit)
        added = append_unique_jsonl(args.output, records)
        total += added
        print(f"{inst_id}: fetched={len(records)} appended={added}")
        if index + 1 < len(instruments):
            time.sleep(0.25)
    print(f"Funding history complete | instruments={len(instruments)} appended={total} | ordersEnabled=False")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
