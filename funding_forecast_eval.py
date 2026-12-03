#!/usr/bin/env python3
"""Evaluate fixed funding-rate forecast baselines chronologically; never place orders."""
from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any

DEFAULT_EWMA_ALPHA = 0.20


def _number(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _direction(value: float) -> int:
    return 1 if value > 0 else (-1 if value < 0 else 0)


def _metrics(pairs: list[tuple[float, float]]) -> dict[str, Any]:
    if not pairs:
        return {"sampleCount": 0, "mae": None, "rmse": None, "meanError": None, "directionAccuracy": None}
    errors = [prediction - actual for prediction, actual in pairs]
    return {
        "sampleCount": len(pairs),
        "mae": sum(abs(error) for error in errors) / len(errors),
        "rmse": math.sqrt(sum(error * error for error in errors) / len(errors)),
        "meanError": sum(errors) / len(errors),
        "directionAccuracy": sum(_direction(pred) == _direction(actual) for pred, actual in pairs) / len(pairs),
    }


def evaluate_records(records: list[dict[str, Any]], *, ewma_alpha: float = DEFAULT_EWMA_ALPHA) -> dict[str, Any]:
    if not 0 < ewma_alpha <= 1:
        raise ValueError("ewma_alpha must be in (0, 1]")
    by_instrument: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for record in records:
        inst_id = str(record.get("instId", ""))
        try:
            timestamp = int(record.get("fundingTimeMs"))
        except (TypeError, ValueError):
            continue
        if not inst_id:
            continue
        by_instrument[inst_id].append({**record, "fundingTimeMs": timestamp})

    results: dict[str, Any] = {}
    for inst_id, rows in sorted(by_instrument.items()):
        rows.sort(key=lambda row: row["fundingTimeMs"])
        seen: set[int] = set()
        clean: list[dict[str, Any]] = []
        for row in rows:
            if row["fundingTimeMs"] in seen:
                continue
            seen.add(row["fundingTimeMs"])
            clean.append(row)

        persistence_pairs: list[tuple[float, float]] = []
        ewma_pairs: list[tuple[float, float]] = []
        archived_pairs: list[tuple[float, float]] = []
        previous_realized: float | None = None
        ewma: float | None = None
        for row in clean:
            actual = _number(row.get("realizedFundingRate"))
            archived = _number(row.get("forecastFundingRate"))
            if actual is None:
                continue
            # Predictions for this settlement are made only from prior realized settlements.
            if previous_realized is not None and ewma is not None:
                persistence_pairs.append((previous_realized, actual))
                ewma_pairs.append((ewma, actual))
            # Archived OKX forecast is evaluated separately; its original publication timestamp
            # is not returned by this history endpoint, so it is not a deployability proof.
            if archived is not None:
                archived_pairs.append((archived, actual))
            if ewma is None:
                ewma = actual
            else:
                ewma = ewma_alpha * actual + (1.0 - ewma_alpha) * ewma
            previous_realized = actual

        results[inst_id] = {
            "settlementCount": len(clean),
            "realizedCount": sum(_number(row.get("realizedFundingRate")) is not None for row in clean),
            "persistence": _metrics(persistence_pairs),
            "ewma": {"alpha": ewma_alpha, **_metrics(ewma_pairs)},
            "okxArchivedForecast": _metrics(archived_pairs),
            "interpretation": "Forecast error only; not a net-profit or trade-edge estimate.",
        }

    return {
        "schemaVersion": 1,
        "mode": "RESEARCH_PAPER_ONLY",
        "ordersEnabled": False,
        "evaluation": "chronological_one_step_ahead",
        "ewmaAlpha": ewma_alpha,
        "instruments": results,
        "timingCaveat": "OKX history does not expose the original forecast publication timestamp; archived forecast scores are not proof of point-in-time deployability.",
    }


def load_jsonl(path: str | Path) -> list[dict[str, Any]]:
    records = []
    with Path(path).open("r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                records.append(json.loads(line))
    return records


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate persistence/EWMA funding forecast baselines")
    parser.add_argument("--input", default="data/funding_history.jsonl")
    parser.add_argument("--output", default="data/funding_forecast_evaluation.json")
    parser.add_argument("--ewma-alpha", type=float, default=DEFAULT_EWMA_ALPHA)
    args = parser.parse_args()
    result = evaluate_records(load_jsonl(args.input), ewma_alpha=args.ewma_alpha)
    destination = Path(args.output)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temp = destination.with_suffix(destination.suffix + ".tmp")
    temp.write_text(json.dumps(result, indent=2, sort_keys=True), encoding="utf-8")
    temp.replace(destination)
    for inst_id, metrics in result["instruments"].items():
        print(
            f"{inst_id} | persistence MAE={metrics['persistence']['mae']} "
            f"| EWMA MAE={metrics['ewma']['mae']} "
            f"| archived OKX MAE={metrics['okxArchivedForecast']['mae']} "
            f"| samples={metrics['realizedCount']}"
        )
    print("Forecast evaluation complete | forecast-error research only | ordersEnabled=False")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
