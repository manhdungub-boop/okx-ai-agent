#!/usr/bin/env python3
"""Read-only discovery of liquid OKX linear USDT swaps with matching spot markets."""
from __future__ import annotations
import argparse
import json
import math
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any

BASE_URL = "https://www.okx.com"
DEFAULT_MIN_TURNOVER_USDT = 5_000_000.0
DEFAULT_LIMIT = 20

def _get_json(path: str, params: dict[str, str]) -> dict[str, Any]:
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(f"{BASE_URL}{path}?{query}", headers={"User-Agent": "okx-paper-funding-universe/1.0"})
    with urllib.request.urlopen(request, timeout=15) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if payload.get("code") != "0":
        raise RuntimeError(f"OKX public API error for {path}: code={payload.get('code')}")
    return payload

def discover_funding_universe(min_turnover_usdt: float = DEFAULT_MIN_TURNOVER_USDT, limit: int = DEFAULT_LIMIT) -> list[str]:
    """Return top liquid live linear USDT swaps that also have a live spot pair.

    Turnover and instrument metadata are public market data. This function never
    reads account state, signs requests, or submits orders. Fail closed on bad inputs.
    """
    if (isinstance(min_turnover_usdt, bool)
            or not isinstance(min_turnover_usdt, (int, float))
            or not math.isfinite(min_turnover_usdt) or min_turnover_usdt < 0):
        raise ValueError("min_turnover_usdt must be a finite non-negative number")
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
        raise ValueError("limit must be an integer between 1 and 100")
    swaps = _get_json("/api/v5/public/instruments", {"instType": "SWAP"}).get("data", [])
    spots = _get_json("/api/v5/public/instruments", {"instType": "SPOT"}).get("data", [])
    tickers = _get_json("/api/v5/market/tickers", {"instType": "SWAP"}).get("data", [])
    live_spot_ids = {row.get("instId") for row in spots if row.get("state") == "live" and row.get("instId")}
    turnover_by_id = {}
    for row in tickers:
        try:
            base_volume = float(row.get("volCcy24h", "nan"))
            last_price = float(row.get("last", "nan"))
            turnover = base_volume * last_price
        except (TypeError, ValueError):
            continue
        if math.isfinite(turnover) and turnover >= min_turnover_usdt:
            turnover_by_id[row.get("instId")] = turnover
    candidates = []
    for row in swaps:
        inst_id = row.get("instId", "")
        if (row.get("state") != "live" or row.get("ctType") != "linear"
                or row.get("settleCcy") != "USDT" or not inst_id.endswith("-USDT-SWAP")):
            continue
        spot_id = inst_id.removesuffix("-SWAP")
        turnover = turnover_by_id.get(inst_id)
        if spot_id in live_spot_ids and turnover is not None:
            candidates.append((turnover, inst_id))
    candidates.sort(key=lambda item: (-item[0], item[1]))
    return [inst_id for _, inst_id in candidates[:limit]]

def build_universe_report(min_turnover_usdt: float = DEFAULT_MIN_TURNOVER_USDT, limit: int = DEFAULT_LIMIT) -> dict[str, Any]:
    from funding_carry import build_report
    instruments = discover_funding_universe(min_turnover_usdt, limit)
    if not instruments:
        return {"generated_at": datetime.now(timezone.utc).isoformat(), "universe": [], "candidates": [], "errors": [{"error": "No instruments passed the liquidity and spot-market filters"}], "execution_enabled": False}
    report = build_report(tuple(instruments))
    report["universe_discovery"] = {"method": "live OKX public SWAP/SPOT instruments and 24h ticker turnover", "minimum_24h_turnover_usdt": min_turnover_usdt, "limit": limit}
    return report

def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only OKX funding universe scanner")
    parser.add_argument("--min-turnover-usdt", type=float, default=DEFAULT_MIN_TURNOVER_USDT)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    parser.add_argument("--output", default="funding_universe_report.json")
    args = parser.parse_args()
    report = build_universe_report(args.min_turnover_usdt, args.limit)
    with open(args.output, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)
    print(json.dumps({"output": args.output, "universe": report.get("universe", []), "candidate_count": len(report.get("candidates", [])), "errors": report.get("errors", []), "execution_enabled": False}, indent=2))
    return 0 if not report.get("errors") else 1

if __name__ == "__main__":
    raise SystemExit(main())
