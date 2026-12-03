#!/usr/bin/env python3
"""Join prospective timestamped funding observations to realized settlements."""
from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any


def _number(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _metrics(pairs: list[tuple[float, float]]) -> dict[str, Any]:
    if not pairs:
        return {"sampleCount": 0, "mae": None, "rmse": None, "meanError": None, "directionAccuracy": None}
    errors = [prediction - actual for prediction, actual in pairs]
    direction = lambda value: 1 if value > 0 else (-1 if value < 0 else 0)
    return {
        "sampleCount": len(pairs),
        "mae": sum(abs(error) for error in errors) / len(errors),
        "rmse": math.sqrt(sum(error * error for error in errors) / len(errors)),
        "meanError": sum(errors) / len(errors),
        "directionAccuracy": sum(direction(pred) == direction(actual) for pred, actual in pairs) / len(pairs),
    }


def evaluate_snapshots(
    snapshots: list[dict[str, Any]],
    history: list[dict[str, Any]],
) -> dict[str, Any]:
    realized: dict[tuple[str, int], float] = {}
    for row in history:
        rate = _number(row.get("realizedFundingRate"))
        try:
            target = int(row.get("fundingTimeMs"))
        except (TypeError, ValueError):
            continue
        inst_id = str(row.get("instId", ""))
        if inst_id and rate is not None:
            realized[(inst_id, target)] = rate

    grouped: dict[tuple[str, str], list[tuple[float, float]]] = defaultdict(list)
    candidates = matched = rejected = 0
    for row in snapshots:
        inst_id = str(row.get("instId", ""))
        forecast = _number(row.get("forecastFundingRate"))
        try:
            observed = int(row.get("observedAtMs"))
            target = int(row.get("targetFundingTimeMs"))
        except (TypeError, ValueError):
            rejected += 1
            continue
        if not inst_id or forecast is None or observed >= target:
            rejected += 1
            continue
        candidates += 1
        actual = realized.get((inst_id, target))
        if actual is None:
            continue
        matched += 1
        field = str(row.get("forecastRateField") or "unknown")
        grouped[(inst_id, field)].append((forecast, actual))

    metrics = {
        f"{inst_id}|{field}": _metrics(pairs)
        for (inst_id, field), pairs in sorted(grouped.items())
    }
    return {
        "schemaVersion": 1,
        "mode": "RESEARCH_PAPER_ONLY",
        "ordersEnabled": False,
        "candidateForecasts": candidates,
        "matchedSettlements": matched,
        "unmatchedForecasts": candidates - matched,
        "rejectedObservations": rejected,
        "metrics": metrics,
        "interpretation": "Prospective forecast error only; does not estimate net trading profitability.",
        "minimumEvidenceWarning": "Do not infer forecast skill until multiple settlement cycles and market regimes have been collected prospectively.",
    }


def _load_jsonl(path: str | Path) -> list[dict[str, Any]]:
    records = []
    source = Path(path)
    if not source.exists():
        return records
    with source.open("r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                records.append(json.loads(line))
    return records


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate prospective funding snapshots against realized history")
    parser.add_argument("--snapshots", default="data/funding_snapshots.jsonl")
    parser.add_argument("--history", default="data/funding_history.jsonl")
    parser.add_argument("--output", default="data/funding_snapshot_evaluation.json")
    args = parser.parse_args()
    result = evaluate_snapshots(_load_jsonl(args.snapshots), _load_jsonl(args.history))
    destination = Path(args.output)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temp = destination.with_suffix(destination.suffix + ".tmp")
    temp.write_text(json.dumps(result, indent=2, sort_keys=True), encoding="utf-8")
    temp.replace(destination)
    print(
        f"Prospective funding evaluation | candidates={result['candidateForecasts']} "
        f"| matched={result['matchedSettlements']} | rejected={result['rejectedObservations']} "
        f"| ordersEnabled=False"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
