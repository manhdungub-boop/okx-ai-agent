#!/usr/bin/env python3
"""Public-data OKX funding scanner. Read-only; produces candidates, never orders."""
from __future__ import annotations

import argparse
import json
import math
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE_URL = "https://www.okx.com"
USER_AGENT = "okx-funding-paper-agent/1.0"
STABLE_BASES = {
    "USDT", "USDC", "USDE", "USDP", "DAI", "FDUSD", "TUSD",
    "PYUSD", "USDG", "USDD", "USDS", "USD1", "BUSD", "USTC",
}


class MarketDataError(RuntimeError):
    """Raised when public exchange data is unavailable or malformed."""


def okx_get(endpoint: str, params: dict[str, str] | None = None) -> list[dict[str, Any]]:
    query = urllib.parse.urlencode(params or {})
    url = f"{BASE_URL}{endpoint}" + (f"?{query}" if query else "")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as exc:
        raise MarketDataError(f"Public request failed for {endpoint}: {exc}") from exc
    if not isinstance(payload, dict) or payload.get("code") != "0" or not isinstance(payload.get("data"), list):
        code = payload.get("code") if isinstance(payload, dict) else "invalid"
        msg = payload.get("msg", "") if isinstance(payload, dict) else "invalid JSON"
        raise MarketDataError(f"Unexpected OKX response: {code} {msg}")
    return payload["data"]


def finite_positive(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def spread_bps(bid: float, ask: float) -> float:
    mid = (bid + ask) / 2.0
    if mid <= 0 or ask < bid:
        return math.inf
    return (ask - bid) / mid * 10_000.0


def settlement_interval_hours(current_ms: Any, next_ms: Any) -> float | None:
    try:
        current, next_time = int(current_ms), int(next_ms)
    except (TypeError, ValueError):
        return None
    delta = next_time - current
    if delta <= 0:
        return None
    hours = delta / 3_600_000.0
    return hours if math.isfinite(hours) and 0 < hours <= 24 else None


def linear_swap_notional_per_contract(instrument: dict[str, Any], mark_price: float) -> float | None:
    """Return quote-currency notional for one supported linear USDT contract."""
    if instrument.get("ctType") != "linear" or instrument.get("settleCcy") != "USDT":
        return None
    ct_val = finite_positive(instrument.get("ctVal"))
    ct_mult = finite_positive(instrument.get("ctMult") or "1")
    if ct_val is None or ct_mult is None:
        return None
    value_ccy = instrument.get("ctValCcy")
    if value_ccy == instrument.get("baseCcy"):
        return ct_val * ct_mult * mark_price
    if value_ccy == "USDT":
        return ct_val * ct_mult
    return None


def build_candidate(
    swap: dict[str, Any],
    spot: dict[str, Any],
    funding: dict[str, Any],
    swap_ticker: dict[str, Any],
    spot_ticker: dict[str, Any],
    *,
    fee_rate: float = 0.001,
    slippage_rate: float = 0.0005,
    max_spread_bps: float = 15.0,
    min_net_funding_bps: float = 2.0,
    basis_buffer_bps: float = 5.0,
    max_basis_bps: float = 30.0,
    min_quote_volume_usdt: float = 1_000_000.0,
    mark_price: float | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    """Evaluate positive-funding Spot-long/Swap-short pair; fail closed on unknown data."""
    inst_id = swap.get("instId", "")
    if swap.get("state") != "live" or spot.get("state") != "live":
        return None, "instrument_not_live"
    if swap.get("instType") not in (None, "SWAP") or swap.get("settleCcy") != "USDT":
        return None, "not_usdt_settled_swap"
    if swap.get("ctType") != "linear":
        return None, "not_linear_contract"
    if not inst_id.endswith("-USDT-SWAP"):
        return None, "not_usdt_perpetual"
    base = swap.get("baseCcy") or inst_id.split("-")[0]
    if base in STABLE_BASES or spot.get("instId") != f"{base}-USDT":
        return None, "no_eligible_spot_pair"

    # OKX's method field identifies which period fundingRate describes.
    # Never infer the period from which timestamps happen to be in the future:
    # current_period maps fundingRate -> fundingTime; next_period maps
    # nextFundingRate -> nextFundingTime. Unknown methods fail closed.
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    method = funding.get("method")
    if method == "current_period":
        rate_field, time_field = "fundingRate", "fundingTime"
    elif method == "next_period":
        rate_field, time_field = "nextFundingRate", "nextFundingTime"
    else:
        return None, "unknown_funding_method"

    rate = _finite(funding.get(rate_field))
    try:
        settlement_ms = int(funding.get(time_field))
    except (TypeError, ValueError):
        settlement_ms = 0
    if rate is None or settlement_ms <= 0:
        return None, "missing_period_rate_or_timestamp"
    if settlement_ms <= now_ms:
        return None, "stale_funding_timestamp"

    mark = _finite(mark_price if mark_price is not None else swap_ticker.get("last"))
    spot_bid, spot_ask = _finite(spot_ticker.get("bidPx")), _finite(spot_ticker.get("askPx"))
    swap_bid, swap_ask = _finite(swap_ticker.get("bidPx")), _finite(swap_ticker.get("askPx"))
    if None in (rate, mark, spot_bid, spot_ask, swap_bid, swap_ask):
        return None, "missing_or_invalid_market_data"
    if rate <= 0:
        return None, "funding_not_positive"
    if spot_bid <= 0 or swap_bid <= 0 or spot_ask < spot_bid or swap_ask < swap_bid:
        return None, "invalid_bid_ask"
    spot_volume = _finite(spot_ticker.get("volCcy24h"))
    swap_volume = _finite(swap_ticker.get("volCcy24h"))
    if spot_volume is None or swap_volume is None:
        return None, "missing_24h_volume"
    # OKX SPOT volCcy24h is already denominated in quote currency (USDT).
    # SWAP volCcy24h is denominated in base currency, so convert using mark.
    spot_quote_volume = spot_volume
    swap_quote_volume = swap_volume * mark
    if min(spot_quote_volume, swap_quote_volume) < min_quote_volume_usdt:
        return None, "quote_volume_below_limit"

    next_funding = funding.get("nextFundingTime")
    funding_time = funding.get("fundingTime")
    interval = settlement_interval_hours(funding_time, next_funding)
    if interval is None:
        return None, "invalid_funding_interval"
    if settlement_ms <= now_ms:
        return None, "stale_funding_timestamp"

    spot_mid = (spot_bid + spot_ask) / 2.0
    basis_bps = (mark - spot_mid) / spot_mid * 10_000.0
    if abs(basis_bps) > max_basis_bps:
        return None, "basis_above_limit"
    spot_spread = spread_bps(spot_bid, spot_ask)
    swap_spread = spread_bps(swap_bid, swap_ask)
    if max(spot_spread, swap_spread) > max_spread_bps:
        return None, "spread_above_limit"

    contract_notional = linear_swap_notional_per_contract(swap, mark)
    if contract_notional is None:
        return None, "unsupported_contract_value_metadata"
    if contract_notional <= 0:
        return None, "invalid_contract_notional"

    # Compare one funding interval against conservative round-trip costs on both legs.
    # Four fills: open/close Spot and open/close Swap.
    gross_funding_bps = rate * 10_000.0
    round_trip_cost_bps = 4.0 * (fee_rate + slippage_rate) * 10_000.0
    spread_cost_bps = spot_spread + swap_spread
    estimated_net_bps = gross_funding_bps - round_trip_cost_bps - spread_cost_bps - basis_buffer_bps
    if estimated_net_bps < min_net_funding_bps:
        return None, "estimated_net_below_threshold"

    return {
        "instId": inst_id,
        "spotInstId": spot.get("instId"),
        "strategy": "LONG_SPOT_SHORT_LINEAR_USDT_SWAP",
        "fundingRate": rate,
        "fundingRateField": rate_field,
        "fundingMethod": method,
        "fundingBps": gross_funding_bps,
        "fundingIntervalHours": interval,
        "settlementTime": str(settlement_ms), 
        "nextFundingTime": next_funding,
        "swapMarkReference": mark,
        "markSpotBasisBps": basis_bps,
        "spotQuoteVolume24hUSDT": spot_quote_volume,
        "swapQuoteVolume24hUSDT": swap_quote_volume,
        "spotBid": spot_bid,
        "spotAsk": spot_ask,
        "swapBid": swap_bid,
        "swapAsk": swap_ask,
        "spotSpreadBps": spot_spread,
        "swapSpreadBps": swap_spread,
        "contractNotionalPerContractUSDT": contract_notional,
        "estimatedRoundTripCostBps": round_trip_cost_bps,
        "estimatedSpreadCostBps": spread_cost_bps,
        "basisRiskBufferBps": basis_buffer_bps,
        "estimatedNetBps": estimated_net_bps,
        "estimatedNetUSDTPer1000": estimated_net_bps / 10.0,
        "dataTimestamp": datetime.now(timezone.utc).isoformat(),
        "mode": "PAPER_CANDIDATE_ONLY",
        "ordersEnabled": False,
    }, None


def _finite(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def scan() -> dict[str, Any]:
    swaps = okx_get("/api/v5/public/instruments", {"instType": "SWAP"})
    spots = okx_get("/api/v5/public/instruments", {"instType": "SPOT"})
    swap_tickers = {x.get("instId"): x for x in okx_get("/api/v5/market/tickers", {"instType": "SWAP"})}
    spot_tickers = {x.get("instId"): x for x in okx_get("/api/v5/market/tickers", {"instType": "SPOT"})}
    spot_by_id = {x.get("instId"): x for x in spots}
    candidates, rejected = [], {}
    fee = float(os.getenv("PAPER_FEE_RATE", "0.001"))
    slippage = float(os.getenv("PAPER_SLIPPAGE_RATE", "0.0005"))
    max_spread = float(os.getenv("MAX_SPREAD_BPS", "15"))
    min_net = float(os.getenv("MIN_NET_FUNDING_BPS", "2"))
    basis_buffer = float(os.getenv("BASIS_RISK_BUFFER_BPS", "5"))
    max_basis = float(os.getenv("MAX_ABS_BASIS_BPS", "30"))
    min_volume = float(os.getenv("MIN_QUOTE_VOLUME_USDT", "1000000"))
    mark_prices = {x.get("instId"): x.get("markPx") for x in okx_get("/api/v5/public/mark-price", {"instType": "SWAP"})}

    for swap in swaps:
        inst_id = swap.get("instId", "")
        if not inst_id.endswith("-USDT-SWAP"):
            continue
        base = swap.get("baseCcy") or inst_id.split("-")[0]
        spot = spot_by_id.get(f"{base}-USDT")
        if not spot:
            rejected["no_eligible_spot_pair"] = rejected.get("no_eligible_spot_pair", 0) + 1
            continue
        try:
            funding_rows = okx_get("/api/v5/public/funding-rate", {"instId": inst_id})
            funding = funding_rows[0] if funding_rows else {}
            result, reason = build_candidate(
                swap, spot, funding, swap_tickers.get(inst_id, {}),
                spot_tickers.get(spot.get("instId"), {}),
                fee_rate=fee, slippage_rate=slippage,
                max_spread_bps=max_spread, min_net_funding_bps=min_net,
                basis_buffer_bps=basis_buffer, max_basis_bps=max_basis,
                min_quote_volume_usdt=min_volume, mark_price=_finite(mark_prices.get(inst_id)),
            )
            if result:
                candidates.append(result)
            else:
                key = reason or "unknown_rejection"
                rejected[key] = rejected.get(key, 0) + 1
        except MarketDataError:
            rejected["public_data_error"] = rejected.get("public_data_error", 0) + 1
        time.sleep(0.08)

    candidates.sort(key=lambda x: x["estimatedNetBps"], reverse=True)
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "mode": "PUBLIC_DATA_PAPER_ONLY",
        "ordersEnabled": False,
        "swapInstrumentsSeen": len(swaps),
        "candidateCount": len(candidates),
        "candidates": candidates[:50],
        "rejections": rejected,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only OKX Funding Rate candidate scanner")
    parser.add_argument("--once", action="store_true", help="run one public-data scan")
    parser.add_argument("--output", default="data/funding_scan.json")
    args = parser.parse_args()
    result = scan()
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(result, indent=2), encoding="utf-8")
    temp.replace(path)
    print(
        f"Funding scan complete | swaps={result['swapInstrumentsSeen']} "
        f"candidates={result['candidateCount']} | mode={result['mode']} "
        f"| ordersEnabled={result['ordersEnabled']}"
    )
    for item in result["candidates"][:10]:
        print(
            f"{item['instId']} funding={item['fundingRate']:.6%} "
            f"interval={item['fundingIntervalHours']:.2f}h "
            f"net≈{item['estimatedNetBps']:.2f}bps / 1000USDT"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
