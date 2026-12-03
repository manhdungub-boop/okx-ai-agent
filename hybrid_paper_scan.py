"""Public-data hybrid signal scanner. Paper candidates only; never submits orders."""
from __future__ import annotations
from dataclasses import asdict, replace
import argparse
import json
import math
from pathlib import Path
from typing import Any, Callable
from agent import DEFAULT_EXCLUDED_BASES, fetch_candles, get_spot_universe, okx_get
from hybrid_regime_router import HybridDecision, route_hybrid_signal

def _active_usdt_swaps() -> set[str]:
    rows = okx_get("/api/v5/public/instruments", {"instType": "SWAP"})
    return {str(row.get("instId")) for row in rows
            if row.get("state") == "live" and str(row.get("instId", "")).endswith("-USDT-SWAP")}

def _current_funding_rate(inst_id: str) -> float | None:
    rows = okx_get("/api/v5/public/funding-rate", {"instId": inst_id})
    if not rows or rows[0].get("fundingRate") in (None, ""):
        return None
    return float(rows[0]["fundingRate"])

def scan_markets(
    universe: list[dict[str, Any]],
    active_swap_ids: set[str],
    candle_fetcher: Callable[[str, int], list[list[str]]],
    funding_fetcher: Callable[[str], float | None],
    max_markets: int = 30,
) -> dict[str, Any]:
    """Evaluate completed Spot candles; require matching Swap confirmation for short candidates."""
    if not isinstance(max_markets, int) or not 1 <= max_markets <= 100:
        raise ValueError("max_markets must be between 1 and 100")
    results: list[dict[str, Any]] = []
    failures: list[dict[str, str]] = []
    excluded: list[dict[str, str]] = []
    for market in universe[:max_markets]:
        inst_id = str(market.get("instId", ""))
        if not inst_id.endswith("-USDT") or not inst_id:
            failures.append({"instId": inst_id, "error": "UNSUPPORTED_SPOT_INSTRUMENT"})
            continue
        base_asset = inst_id.split("-", 1)[0].upper()
        if base_asset in DEFAULT_EXCLUDED_BASES:
            excluded.append({"instId": inst_id, "reason": "STABLECOIN_BASE_ASSET"})
            continue
        try:
            spot_candles = candle_fetcher(inst_id, 120)
            decision = route_hybrid_signal(inst_id, spot_candles)
            if decision.side == "EXIT_LONG":
                decision = replace(decision, action="NO_TRADE", side="FLAT",
                                   reason="Exit candidate suppressed: scanner has no verified paper-position state")
            funding_rate = None
            swap_id = inst_id + "-SWAP"
            if decision.action == "FUTURES_SHORT_PAPER":
                if swap_id not in active_swap_ids:
                    decision = replace(decision, action="NO_TRADE", side="FLAT",
                                        reason="Matching live USDT-M swap is unavailable")
                else:
                    swap_candles = candle_fetcher(swap_id, 120)
                    swap_decision = route_hybrid_signal(swap_id, swap_candles)
                    spot_ts = spot_candles[-1][0] if spot_candles else None
                    swap_ts = swap_candles[-1][0] if swap_candles else None
                    if not spot_ts or spot_ts != swap_ts:
                        decision = replace(decision, action="NO_TRADE", side="FLAT",
                                            reason="Spot and perpetual latest completed candle timestamps do not match")
                    elif swap_decision.action != "FUTURES_SHORT_PAPER":
                        decision = replace(decision, action="NO_TRADE", side="FLAT",
                                            reason="Spot and perpetual trend confirmations disagree")
                    else:
                        funding_rate = funding_fetcher(swap_id)
                        if funding_rate is None or not math.isfinite(float(funding_rate)):
                            funding_rate = None
                            decision = replace(decision, action="NO_TRADE", side="FLAT",
                                                reason="Current perpetual funding unavailable or invalid; short candidate blocked")
            item = asdict(decision)
            item.update({"spot_inst_id": inst_id, "swap_inst_id": swap_id if decision.side == "SHORT" else None,
                         "spot_quote_volume_24h_usdt": market.get("quote_volume"),
                         "current_funding_rate": funding_rate,
                         "short_funding_cost_warning": bool(decision.side == "SHORT" and funding_rate is not None and funding_rate < 0),
                         "source": "OKX public market data",
                         "execution_enabled": False})
            results.append(item)
        except Exception as exc:
            failures.append({"instId": inst_id, "error": f"{type(exc).__name__}: {exc}"})
    return {
        "mode": "PAPER_SIGNAL_ONLY", "markets_requested": min(len(universe), max_markets),
        "markets_evaluated": len(results), "markets_excluded": excluded,
        "market_data_failures": failures, "signals": results, "orders_submitted": 0, "execution_enabled": False,
        "account_api_used": False, "withdrawals_enabled": False,
    }

def run_public_scan(max_markets: int = 30) -> dict[str, Any]:
    universe = get_spot_universe()
    return scan_markets(universe, _active_usdt_swaps(), fetch_candles, _current_funding_rate, max_markets)

def main() -> int:
    parser = argparse.ArgumentParser(description="Scan public OKX markets for hybrid paper signals")
    parser.add_argument("--max-markets", type=int, default=30)
    parser.add_argument("--output", default="data/hybrid_paper_scan.json")
    args = parser.parse_args()
    report = run_public_scan(args.max_markets)
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("mode", "markets_requested", "markets_evaluated",
                                             "market_data_failures", "orders_submitted", "execution_enabled")}, indent=2))
    return 0 if not report["market_data_failures"] else 1

if __name__ == "__main__":
    raise SystemExit(main())