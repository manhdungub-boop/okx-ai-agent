#!/usr/bin/env python3
"""Collect timestamped OKX public funding observations for prospective Paper research."""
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


def _timestamp(value: Any) -> int | None:
    try:
        result = int(value)
    except (TypeError, ValueError):
        return None
    return result if result > 0 else None


def _ticker_fields(row: dict[str, Any] | None) -> dict[str, float | None]:
    row = row or {}
    return {
        "bidPx": _finite(row.get("bidPx")),
        "askPx": _finite(row.get("askPx")),
        "bidSz": _finite(row.get("bidSz")),
        "askSz": _finite(row.get("askSz")),
        "last": _finite(row.get("last")),
        "volCcy24h": _finite(row.get("volCcy24h")),
    }


def normalize_snapshot(
    inst_id: str,
    funding: dict[str, Any],
    *,
    observed_at_ms: int,
    swap_ticker: dict[str, Any] | None = None,
    spot_ticker: dict[str, Any] | None = None,
    mark_price: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not inst_id.endswith("-USDT-SWAP"):
        raise ValueError("Only USDT-settled perpetual swaps are supported")
    exchange_ts = _timestamp(funding.get("ts"))
    method = funding.get("method")
    rate_field: str | None = None
    target_field: str | None = None
    rate: float | None = None
    target_ms: int | None = None

    # OKX documents current_period -> fundingRate and next_period -> nextFundingRate.
    # Never cross-pair a rate with the other period's timestamp.
    if method == "current_period":
        rate_field, target_field = "fundingRate", "fundingTime"
    elif method == "next_period":
        rate_field, target_field = "nextFundingRate", "nextFundingTime"
    if rate_field:
        rate = _finite(funding.get(rate_field))
        target_ms = _timestamp(funding.get(target_field))
    if target_ms is not None and target_ms <= observed_at_ms:
        rate = None

    spot_id = inst_id.removesuffix("-SWAP")
    return {
        "schemaVersion": 1,
        "instId": inst_id,
        "spotInstId": spot_id,
        "observedAtMs": int(observed_at_ms),
        "observedAt": datetime.fromtimestamp(observed_at_ms / 1000, timezone.utc).isoformat(),
        "exchangeTsMs": exchange_ts,
        "method": method,
        "forecastRateField": rate_field,
        "forecastTargetField": target_field,
        "forecastFundingRate": rate,
        "targetFundingTimeMs": target_ms if rate is not None else None,
        "fundingRate": _finite(funding.get("fundingRate")),
        "fundingTimeMs": _timestamp(funding.get("fundingTime")),
        "nextFundingRate": _finite(funding.get("nextFundingRate")),
        "nextFundingTimeMs": _timestamp(funding.get("nextFundingTime")),
        "settFundingRate": _finite(funding.get("settFundingRate")),
        "settState": funding.get("settState"),
        "formulaType": funding.get("formulaType"),
        "minFundingRate": _finite(funding.get("minFundingRate")),
        "maxFundingRate": _finite(funding.get("maxFundingRate")),
        "swapTopOfBook": _ticker_fields(swap_ticker),
        "spotTopOfBook": _ticker_fields(spot_ticker),
        "markPrice": _finite((mark_price or {}).get("markPx")),
        "source": "OKX_PUBLIC_API",
        "mode": "RESEARCH_PAPER_ONLY",
        "ordersEnabled": False,
    }


def collect_snapshots(
    instruments: list[str],
    *,
    getter: Callable[..., list[dict[str, Any]]] = okx_get,
    clock_ms: Callable[[], int] | None = None,
    sleeper: Callable[[float], None] = time.sleep,
) -> list[dict[str, Any]]:
    if not instruments:
        raise ValueError("at least one instrument is required")
    for inst_id in instruments:
        if not inst_id.endswith("-USDT-SWAP"):
            raise ValueError(f"unsupported instrument: {inst_id}")

    swap_tickers = {
        row.get("instId"): row
        for row in getter("/api/v5/market/tickers", {"instType": "SWAP"})
        if row.get("instId")
    }
    spot_tickers = {
        row.get("instId"): row
        for row in getter("/api/v5/market/tickers", {"instType": "SPOT"})
        if row.get("instId")
    }
    now = clock_ms or (lambda: int(time.time() * 1000))
    records: list[dict[str, Any]] = []
    for index, inst_id in enumerate(instruments):
        funding_rows = getter("/api/v5/public/funding-rate", {"instId": inst_id})
        if not funding_rows:
            raise RuntimeError(f"missing funding response for {inst_id}")
        observed_at_ms = now()
        mark_rows = getter(
            "/api/v5/public/mark-price",
            {"instType": "SWAP", "instId": inst_id},
        )
        mark = mark_rows[0] if mark_rows else {}
        records.append(normalize_snapshot(
            inst_id,
            funding_rows[0],
            observed_at_ms=observed_at_ms,
            swap_ticker=swap_tickers.get(inst_id),
            spot_ticker=spot_tickers.get(inst_id.removesuffix("-SWAP")),
            mark_price=mark,
        ))
        if index + 1 < len(instruments):
            sleeper(0.12)
    return records


def append_unique_jsonl(path: str | Path, records: list[dict[str, Any]]) -> int:
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    existing: set[tuple[str, int]] = set()
    if destination.exists():
        with destination.open("r", encoding="utf-8") as handle:
            for line in handle:
                if line.strip():
                    row = json.loads(line)
                    existing.add((str(row["instId"]), int(row["observedAtMs"])))
    added = 0
    with destination.open("a", encoding="utf-8") as handle:
        for row in records:
            key = (str(row["instId"]), int(row["observedAtMs"]))
            if key in existing:
                continue
            handle.write(json.dumps(row, sort_keys=True, separators=(",", ":")) + "\n")
            existing.add(key)
            added += 1
        handle.flush()
    return added


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect timestamped public OKX funding snapshots")
    parser.add_argument("--instruments", default=",".join(DEFAULT_INSTRUMENTS))
    parser.add_argument("--output", default="data/funding_snapshots.jsonl")
    args = parser.parse_args()
    instruments = [value.strip().upper() for value in args.instruments.split(",") if value.strip()]
    rows = collect_snapshots(instruments)
    added = append_unique_jsonl(args.output, rows)
    for row in rows:
        print(
            f"{row['instId']} | method={row['method']} | "
            f"forecastField={row['forecastRateField']} | target={row['targetFundingTimeMs']} | "
            f"ordersEnabled=False"
        )
    print(f"Snapshots collected={len(rows)} appended={added} | ordersEnabled=False")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
