"""Research-only mean-reversion candidate; never wired into live execution."""
from __future__ import annotations
from dataclasses import dataclass
import math
from agent import rsi

@dataclass
class CandidateSignal:
    action: str

def mean_reversion_signal(inst_id: str, candles: list[list[str]]) -> CandidateSignal | None:
    del inst_id
    if len(candles) < 30:
        return None
    closes=[float(row[4]) for row in candles]
    if any(not math.isfinite(x) or x <= 0 for x in closes[-30:]):
        return None
    window=closes[-20:]
    mid=sum(window)/20
    variance=sum((x-mid)**2 for x in window)/20
    lower=mid-2*math.sqrt(variance)
    strength=rsi(closes,14)
    if strength is None:
        return None
    if closes[-1] < lower and strength < 30:
        return CandidateSignal("BUY")
    if closes[-1] > mid or strength > 55:
        return CandidateSignal("SELL")
    return CandidateSignal("HOLD")
