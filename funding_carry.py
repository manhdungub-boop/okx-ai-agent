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


def fetch_order_book(inst_id: str, depth: int = 20) -> dict[str, Any]:
    """Fetch a public L2 order book snapshot; no account credentials required."""
    payload = _get_json(
        "/api/v5/market/books", {"instId": inst_id, "sz": str(min(max(depth, 5), 400))}
    )
    if not payload.get("data"):
        raise RuntimeError(f"No order book data for {inst_id}")
    return payload["data"][0]


def fetch_swap_instrument(inst_id: str) -> dict[str, Any]:
    payload = _get_json(
        "/api/v5/public/instruments", {"instType": "SWAP", "instId": inst_id}
    )
    if not payload.get("data"):
        raise RuntimeError(f"No instrument metadata for {inst_id}")
    return payload["data"][0]



def fetch_spot_instrument(inst_id: str) -> dict[str, Any]:
    payload = _get_json(
        "/api/v5/public/instruments", {"instType": "SPOT", "instId": inst_id}
    )
    if not payload.get("data"):
        raise RuntimeError(f"No spot instrument metadata for {inst_id}")
    return payload["data"][0]


def evaluate_market_microstructure(
    spot_inst_id: str,
    swap_inst_id: str,
    spot_book: dict[str, Any],
    swap_book: dict[str, Any],
    instrument: dict[str, Any],
    funding_income_pct: float,
    spot_instrument: dict[str, Any] | None = None,
    fee_rate_per_fill: float = 0.001,
    target_notional_usdt: float = 1000.0,
    max_book_age_ms: int = 5000,
    basis_stress_bps: float = 25.0,
    max_hedge_mismatch_pct: float = 0.1,
    now_ms: int | None = None,
) -> dict[str, Any]:
    """Estimate executable long-spot/short-swap carry from both books, fail-closed."""
    import math

    now_ms = int(now_ms if now_ms is not None else datetime.now(timezone.utc).timestamp() * 1000)

    def number(value: Any) -> float | None:
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            return None
        return parsed if math.isfinite(parsed) else None

    def levels(book: dict[str, Any], side: str) -> list[tuple[float, float]]:
        parsed = []
        for level in book.get(side, []):
            if not isinstance(level, (list, tuple)) or len(level) < 2:
                continue
            price, size = number(level[0]), number(level[1])
            if price is not None and size is not None and price > 0 and size > 0:
                parsed.append((price, size))
        return parsed

    def vwap(rows: list[tuple[float, float]], quantity: float) -> float | None:
        remaining, value = quantity, 0.0
        for price, available in rows:
            taken = min(remaining, available)
            value += taken * price
            remaining -= taken
            if remaining <= max(quantity * 1e-10, 1e-12):
                return value / quantity
        return None

    if (not math.isfinite(target_notional_usdt) or target_notional_usdt <= 0
            or not math.isfinite(fee_rate_per_fill) or fee_rate_per_fill < 0
            or not math.isfinite(basis_stress_bps) or basis_stress_bps < 0
            or not math.isfinite(max_hedge_mismatch_pct) or max_hedge_mismatch_pct < 0):
        raise ValueError("Notional, fee, basis stress and hedge tolerance must be finite and valid")

    spot_ts, swap_ts = number(spot_book.get("ts")), number(swap_book.get("ts"))
    spot_age = now_ms - int(spot_ts) if spot_ts is not None else None
    swap_age = now_ms - int(swap_ts) if swap_ts is not None else None
    freshness_ok = (
        spot_age is not None and swap_age is not None
        and 0 <= spot_age <= max_book_age_ms
        and 0 <= swap_age <= max_book_age_ms
    )

    base_ccy = spot_inst_id.split("-")[0]
    contract_value = number(instrument.get("ctVal"))
    contract_multiplier = number(instrument.get("ctMult") or "1")
    swap_lot = number(instrument.get("lotSz"))
    swap_min = number(instrument.get("minSz"))
    spot_lot = number((spot_instrument or {}).get("lotSz"))
    spot_min = number((spot_instrument or {}).get("minSz"))
    metadata_ok = (
        instrument.get("instId") == swap_inst_id
        and instrument.get("state") == "live"
        and instrument.get("ctType") == "linear"
        and instrument.get("settleCcy") == "USDT"
        and instrument.get("ctValCcy") == base_ccy
        and contract_value is not None and contract_value > 0
        and contract_multiplier is not None and contract_multiplier > 0
        and swap_lot is not None and swap_lot > 0
        and swap_min is not None and swap_min >= 0
        and spot_instrument is not None
        and spot_instrument.get("instId") == spot_inst_id
        and spot_instrument.get("state") == "live"
        and spot_lot is not None and spot_lot > 0
        and spot_min is not None and spot_min >= 0
    )

    spot_bids, spot_asks = levels(spot_book, "bids"), levels(spot_book, "asks")
    swap_bids, swap_asks = levels(swap_book, "bids"), levels(swap_book, "asks")
    book_shape_ok = bool(spot_bids and spot_asks and swap_bids and swap_asks)
    if not (freshness_ok and metadata_ok and book_shape_ok):
        return {
            "confirmed": False, "status": "NO_TRADE",
            "checks": {
                "order_books_fresh": freshness_ok,
                "linear_usdt_contract_metadata_valid": metadata_ok,
                "spot_and_swap_lot_metadata_valid": metadata_ok,
                "both_books_have_two_sided_depth": book_shape_ok,
            },
            "errors": ["Stale/missing books or unsupported instrument metadata; fail closed."],
            "execution_enabled": False,
        }

    spot_mid = (spot_bids[0][0] + spot_asks[0][0]) / 2
    requested_base_quantity = target_notional_usdt / spot_mid
    contract_base_quantity = contract_value * contract_multiplier
    raw_contracts = requested_base_quantity / contract_base_quantity
    contracts = math.floor((raw_contracts + 1e-12) / swap_lot) * swap_lot
    swap_base_quantity = contracts * contract_base_quantity
    base_quantity = math.floor((swap_base_quantity + 1e-12) / spot_lot) * spot_lot
    hedge_mismatch_pct = (
        abs(swap_base_quantity - base_quantity) / max(swap_base_quantity, base_quantity) * 100
        if max(swap_base_quantity, base_quantity) > 0 else math.inf
    )
    size_ok = (
        contracts >= swap_min and base_quantity >= spot_min
        and base_quantity > 0 and contracts > 0
        and hedge_mismatch_pct <= max_hedge_mismatch_pct
    )
    if not size_ok:
        return {
            "confirmed": False, "status": "NO_TRADE",
            "checks": {
                "order_books_fresh": True,
                "linear_usdt_contract_metadata_valid": True,
                "spot_and_swap_lot_metadata_valid": True,
                "order_sizes_meet_exchange_steps": contracts >= swap_min and base_quantity >= spot_min,
                "delta_hedge_mismatch_within_tolerance": hedge_mismatch_pct <= max_hedge_mismatch_pct,
            },
            "estimated_base_quantity": base_quantity,
            "estimated_swap_contracts": contracts,
            "hedge_mismatch_pct": hedge_mismatch_pct,
            "errors": ["Rounded spot/swap quantities violate exchange minimums or hedge tolerance; fail closed."],
            "execution_enabled": False,
        }

    # Entry: buy spot at asks, sell swap at bids. Exit: sell spot at bids,
    # buy swap at asks. Respect both exchanges' quantity increments.
    spot_entry = vwap(spot_asks, base_quantity)
    spot_exit = vwap(spot_bids, base_quantity)
    swap_entry_contracts = vwap(swap_bids, contracts)
    swap_exit_contracts = vwap(swap_asks, contracts)
    if any(value is None for value in (spot_entry, spot_exit, swap_entry_contracts, swap_exit_contracts)):
        return {
            "confirmed": False, "status": "NO_TRADE",
            "checks": {
                "order_books_fresh": True,
                "linear_usdt_contract_metadata_valid": True,
                "spot_and_swap_lot_metadata_valid": True,
                "sufficient_depth_for_target_notional": False,
            },
            "errors": ["Insufficient executable depth for rounded order sizes; fail closed."],
            "execution_enabled": False,
        }

    spot_notional = base_quantity * spot_entry
    swap_notional = swap_base_quantity * swap_entry_contracts
    entry_basis_bps = (swap_entry_contracts - spot_entry) / spot_entry * 10000
    exit_basis_bps = (swap_exit_contracts - spot_exit) / spot_exit * 10000
    price_pnl_usdt = (
        base_quantity * (spot_exit - spot_entry)
        + swap_base_quantity * (swap_entry_contracts - swap_exit_contracts)
    )
    price_pnl_pct = price_pnl_usdt / target_notional_usdt * 100
    # Two fills per leg: entry and exit on spot and swap, charged on each leg's notional.
    fee_cost_pct = (
        2 * fee_rate_per_fill * (spot_notional + swap_notional)
        / target_notional_usdt * 100
    )
    funding_income_usdt = funding_income_pct / 100 * swap_notional
    funding_income_on_target_pct = funding_income_usdt / target_notional_usdt * 100
    basis_stress_pct = basis_stress_bps / 100
    net_after_basis_pct = funding_income_on_target_pct + price_pnl_pct - fee_cost_pct
    stress_adjusted_net_pct = net_after_basis_pct - basis_stress_pct
    confirmed = stress_adjusted_net_pct > 0

    return {
        "confirmed": confirmed,
        "status": "PAPER_WATCH_CANDIDATE" if confirmed else "NO_TRADE",
        "target_notional_usdt": target_notional_usdt,
        "estimated_base_quantity": base_quantity,
        "estimated_swap_contracts": contracts,
        "hedge_mismatch_pct": hedge_mismatch_pct,
        "spot_notional_usdt": spot_notional,
        "swap_notional_usdt": swap_notional,
        "spot_entry_vwap": spot_entry,
        "spot_exit_vwap": spot_exit,
        "swap_entry_vwap": swap_entry_contracts,
        "swap_exit_vwap": swap_exit_contracts,
        "entry_basis_bps": entry_basis_bps,
        "exit_basis_bps": exit_basis_bps,
        "estimated_price_pnl_pct_before_fees": price_pnl_pct,
        "estimated_fee_cost_pct": fee_cost_pct,
        "projected_funding_income_pct": funding_income_on_target_pct,
        "estimated_net_after_book_execution_and_fees_pct": net_after_basis_pct,
        "basis_widening_stress_bps": basis_stress_bps,
        "stress_adjusted_net_pct": stress_adjusted_net_pct,
        "book_age_ms": {"spot": spot_age, "swap": swap_age},
        "checks": {
            "order_books_fresh": True,
            "linear_usdt_contract_metadata_valid": True,
            "spot_and_swap_lot_metadata_valid": True,
            "order_sizes_meet_exchange_steps": True,
            "delta_hedge_mismatch_within_tolerance": True,
            "both_books_have_two_sided_depth": True,
            "sufficient_depth_for_target_notional": True,
            "net_positive_after_basis_and_fees": net_after_basis_pct > 0,
            "net_positive_after_basis_stress": confirmed,
        },
        "execution_enabled": False,
        "limitations": [
            "This is a snapshot estimate, not a fill simulation or guaranteed exit price.",
            "The 25 bps basis-widening stress is a configurable scenario, not a forecast.",
            "Order books can change before execution; latency, impact, margin and liquidation risk remain.",
            "No authenticated account API or order placement is used.",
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
            funding_result = evaluate_funding_carry(
                inst_id, current, history, fee_rate_per_fill, slippage_per_fill
            )
            spot_inst_id = inst_id.removesuffix("-SWAP")
            spot_book = fetch_order_book(spot_inst_id)
            swap_book = fetch_order_book(inst_id)
            instrument = fetch_swap_instrument(inst_id)
            spot_instrument = fetch_spot_instrument(spot_inst_id)
            market_result = evaluate_market_microstructure(
                spot_inst_id, inst_id, spot_book, swap_book, instrument,
                funding_result["projected_funding_income_pct"],
                spot_instrument=spot_instrument,
                fee_rate_per_fill=fee_rate_per_fill,
            )
            funding_result["market_microstructure"] = market_result
            if funding_result["status"] != "PAPER_WATCH_CANDIDATE" or not market_result["confirmed"]:
                funding_result["status"] = "NO_TRADE"
            results.append(funding_result)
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
