"""Historical hybrid signal-to-paper-portfolio runner. Public/historical data only."""
from __future__ import annotations
import argparse
import json
import math
from pathlib import Path
from datetime import datetime, timezone
from typing import Any, Callable
from agent import calculate_atr
from hybrid_regime_router import route_hybrid_signal
from hybrid_paper_portfolio import run_paper_portfolio

def _to_rows(raw: list[list[Any]], inst: str) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or len(raw) < 2:
        raise ValueError(f"{inst}: at least two candles are required")
    rows=[]
    for candle in raw:
        if not isinstance(candle, (list, tuple)) or len(candle) < 6:
            raise ValueError(f"{inst}: candle must contain timestamp, OHLC and volume")
        try:
            timestamp_value = float(candle[0])
            values = [float(value) for value in candle[1:6]]
        except (TypeError, ValueError):
            raise ValueError(f"{inst}: candle fields must be numeric") from None
        if not math.isfinite(timestamp_value) or not timestamp_value.is_integer():
            raise ValueError(f"{inst}: timestamp must be a finite integer in milliseconds")
        if any(not math.isfinite(value) for value in values):
            raise ValueError(f"{inst}: OHLCV values must be finite")
        rows.append({"timestamp":int(timestamp_value),"open":values[0],"high":values[1],
                     "low":values[2],"close":values[3],"volume":values[4]})
    return rows

def build_hybrid_signals(
    raw_candles: dict[str, list[list[Any]]],
    funding_events: dict[str, list[dict[str, Any]]],
    router: Callable[[str, list[list[str]]], Any] = route_hybrid_signal,
    atr_calculator: Callable[[list[list[str]]], float | None] = calculate_atr,
) -> tuple[dict[str, dict[int, dict[str, Any]]], dict[str, int]]:
    """Create next-bar paper entries; SHORT needs paired Swap confirmation and funding history."""
    if not raw_candles:
        raise ValueError("historical candles are required")
    clocks={inst:[int(c[0]) for c in candles] for inst,candles in raw_candles.items()}
    if any(not candles for candles in raw_candles.values()):
        raise ValueError("empty instrument history")
    first_clock=next(iter(clocks.values()))
    if any(clock != first_clock for clock in clocks.values()):
        raise ValueError("Spot and Swap histories must have identical completed-candle timestamps")
    signals: dict[str, dict[int, dict[str, Any]]] = {}
    counts={"spot_long":0,"futures_short":0,"blocked_short_no_swap":0,
            "blocked_short_disagreement":0,"blocked_short_no_funding":0,"invalid_atr":0}
    spot_ids=[x for x in raw_candles if x.endswith("-USDT")]
    for spot_id in spot_ids:
        swap_id=spot_id+"-SWAP"
        spot_raw=raw_candles[spot_id]
        for index in range(64,len(spot_raw)-1):
            prefix=spot_raw[:index+1]
            decision=router(spot_id,[list(map(str,c)) for c in prefix])
            target_inst=None
            side=None
            if decision.action=="SPOT_LONG_PAPER":
                target_inst=spot_id
                side="LONG"
            elif decision.action=="FUTURES_SHORT_PAPER":
                if swap_id not in raw_candles:
                    counts["blocked_short_no_swap"]+=1
                    continue
                swap_prefix=raw_candles[swap_id][:index+1]
                swap_decision=router(swap_id,[list(map(str,c)) for c in swap_prefix])
                if swap_decision.action!="FUTURES_SHORT_PAPER":
                    counts["blocked_short_disagreement"]+=1
                    continue
                events=funding_events.get(swap_id,[])
                if not events:
                    counts["blocked_short_no_funding"]+=1
                    continue
                target_inst=swap_id
                side="SHORT"
            else:
                continue
            candles_for_risk=raw_candles[target_inst][:index+1]
            atr=atr_calculator([list(map(str,c)) for c in candles_for_risk])
            if atr is None or not math.isfinite(float(atr)) or float(atr)<=0:
                counts["invalid_atr"]+=1
                continue
            signals.setdefault(target_inst,{})[index]={"side":side,"stop_distance":2.0*float(atr),
                                                        "strategy":decision.strategy}
            counts["spot_long" if side=="LONG" else "futures_short"]+=1
    return signals,counts

def run_dataset(payload: dict[str, Any]) -> dict[str, Any]:
    raw=payload.get("candles")
    if not isinstance(raw,dict) or not raw:
        raise ValueError("input JSON must include a non-empty candles object")
    funding=payload.get("funding_events",{})
    if not isinstance(funding,dict):
        raise ValueError("funding_events must be an object keyed by instrument")
    candles={inst:_to_rows(rows,inst) for inst,rows in raw.items()}
    signals,counts=build_hybrid_signals(raw,funding)
    report=run_paper_portfolio(candles,signals,funding,
                               initial_equity_usdt=payload.get("initial_equity_usdt",1000.0),
                               fee_rate=payload.get("fee_rate",0.001),
                               slippage=payload.get("slippage",0.0005))
    report["signal_counts"]=counts
    report["paper_only"]=True
    report["schema_version"]="1.0"
    report["generated_at_utc"]=datetime.now(timezone.utc).isoformat()
    report["data_source"]="user-supplied historical OHLCV and funding events"
    report["execution_enabled"]=False
    report["orders_submitted"]=0
    return report

def main() -> int:
    parser=argparse.ArgumentParser(description="Run historical hybrid Spot/Swap paper portfolio")
    parser.add_argument("--input",required=True,help="JSON containing candles and historical funding_events")
    parser.add_argument("--output",default="data/hybrid_paper_portfolio_report.json")
    args=parser.parse_args()
    payload=json.loads(Path(args.input).read_text(encoding="utf-8"))
    report=run_dataset(payload)
    out=Path(args.output)
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(json.dumps(report,indent=2),encoding="utf-8")
    print(json.dumps({k:report[k] for k in ("mode","closed_trades","net_pnl_usdt","profit_factor",
          "max_drawdown_pct","signal_counts","execution_enabled","orders_submitted")},indent=2))
    return 0

if __name__=="__main__":
    raise SystemExit(main())
