"""Research-only Donchian breakout candidate; never wired into live execution."""
from __future__ import annotations
from dataclasses import dataclass
import math
from agent import ema

@dataclass
class CandidateSignal:
    action: str

def donchian_breakout_signal(inst_id: str, candles: list[list[str]]) -> CandidateSignal | None:
    del inst_id
    if len(candles) < 60:
        return None
    closes=[float(row[4]) for row in candles]
    highs=[float(row[2]) for row in candles]
    lows=[float(row[3]) for row in candles]
    if any(not math.isfinite(x) or x <= 0 for x in closes[-60:]+highs[-60:]+lows[-60:]):
        return None
    e20,e50=ema(closes,20),ema(closes,50)
    if not e20 or not e50:
        return None
    close=closes[-1]
    prior_high=max(highs[-21:-1])
    prior_low=min(lows[-11:-1])
    if close > prior_high and close > e50[-1]:
        return CandidateSignal("BUY")
    if close < prior_low or close < e20[-1]:
        return CandidateSignal("SELL")
    return CandidateSignal("HOLD")
