"""Collect a bounded, aligned public OKX history sample for hybrid paper research."""
from __future__ import annotations
import argparse
import json
import math
import time
from pathlib import Path
from typing import Any, Callable
from agent import fetch_candles, get_spot_universe, okx_get
from hybrid_paper_portfolio_runner import run_dataset

def collect_public_dataset(
    max_markets: int = 10,
    universe_provider: Callable[[], list[dict[str, Any]]] = get_spot_universe,
    candles_provider: Callable[[str,int], list[list[str]]] = fetch_candles,
    public_get: Callable[[str,dict[str,str]], list[dict[str,Any]]] = okx_get,
) -> dict[str, Any]:
    if not isinstance(max_markets,int) or not 1<=max_markets<=20:
        raise ValueError("max_markets must be between 1 and 20")
    universe=universe_provider()[:max_markets]
    swaps=public_get("/api/v5/public/instruments",{"instType":"SWAP"})
    active={str(x.get("instId")) for x in swaps
            if x.get("state")=="live" and str(x.get("instId","")).endswith("-USDT-SWAP")}
    candles: dict[str,list[list[str]]]={}
    errors=[]
    for market in universe:
        spot_id=str(market.get("instId",""))
        if not spot_id.endswith("-USDT"):
            continue
        try:
            spot=candles_provider(spot_id,120)
            if len(spot)<65:
                errors.append({"instId":spot_id,"error":"INSUFFICIENT_SPOT_HISTORY"})
                continue
            candles[spot_id]=spot
        except Exception as exc:
            errors.append({"instId":spot_id,"error":f"SPOT:{type(exc).__name__}:{exc}"})
            continue
        swap_id=spot_id+"-SWAP"
        if swap_id in active:
            try:
                swap=candles_provider(swap_id,120)
                if len(swap)>=65:
                    candles[swap_id]=swap
                else:
                    errors.append({"instId":swap_id,"error":"INSUFFICIENT_SWAP_HISTORY"})
            except Exception as exc:
                errors.append({"instId":swap_id,"error":f"SWAP:{type(exc).__name__}:{exc}"})
        time.sleep(0.08)
    if not candles:
        raise RuntimeError("No instrument returned enough completed public candles")
    # Align every instrument to the exact common completed-candle clock.
    timestamp_sets=[{int(row[0]) for row in rows} for rows in candles.values()]
    common=sorted(set.intersection(*timestamp_sets))
    if len(common)<65:
        raise RuntimeError(f"Only {len(common)} aligned completed candles; at least 65 required")
    common=common[-120:]
    aligned={}
    for inst,rows in candles.items():
        by_ts={int(row[0]):row for row in rows}
        aligned[inst]=[by_ts[ts] for ts in common]
    funding={}
    for inst in [x for x in aligned if x.endswith("-USDT-SWAP")]:
        try:
            records=public_get("/api/v5/public/funding-rate-history",{"instId":inst,"limit":"100"})
            events=[]
            for row in records:
                ts=int(row.get("fundingTime"))
                raw_rate=row.get("fundingRate",row.get("realizedRate"))
                rate=float(raw_rate)
                if math.isfinite(rate) and common[0] <= ts <= common[-1]:
                    events.append({"timestamp":ts,"rate":rate})
            funding[inst]=sorted(events,key=lambda x:x["timestamp"])
        except Exception as exc:
            errors.append({"instId":inst,"error":f"FUNDING:{type(exc).__name__}:{exc}"})
            funding[inst]=[]
        time.sleep(0.08)
    return {"candles":aligned,"funding_events":funding,"initial_equity_usdt":1000.0,
            "fee_rate":0.001,"slippage":0.0005,
            "collection":{"source":"OKX public endpoints","timeframe":"1H","markets_requested":max_markets,
                          "markets_collected":len(aligned),"aligned_completed_candles":len(common),
                          "errors":errors,"account_api_used":False,"credentials_used":False}}

def main() -> int:
    parser=argparse.ArgumentParser(description="Collect bounded public OKX history and run hybrid paper portfolio")
    parser.add_argument("--max-markets",type=int,default=10)
    parser.add_argument("--dataset-output",default="data/hybrid_public_history.json")
    parser.add_argument("--report-output",default="data/hybrid_public_portfolio_report.json")
    args=parser.parse_args()
    dataset=collect_public_dataset(args.max_markets)
    dataset_path=Path(args.dataset_output)
    dataset_path.parent.mkdir(parents=True,exist_ok=True)
    dataset_path.write_text(json.dumps(dataset,indent=2),encoding="utf-8")
    report=run_dataset(dataset)
    report["collection"]=dataset["collection"]
    report_path=Path(args.report_output)
    report_path.parent.mkdir(parents=True,exist_ok=True)
    report_path.write_text(json.dumps(report,indent=2),encoding="utf-8")
    print(json.dumps({k:report[k] for k in ("mode","closed_trades","net_pnl_usdt","net_return_pct",
          "profit_factor","max_drawdown_pct","signal_counts","collection","execution_enabled","orders_submitted")},indent=2))
    return 0

if __name__=="__main__":
    raise SystemExit(main())
