"""Research-only time-series momentum candidate; never used by the live scanner."""
from __future__ import annotations

from dataclasses import dataclass

from agent import ema


@dataclass
class CandidateSignal:
    action: str


def time_series_momentum_signal(
    inst_id: str, candles: list[list[str]]
) -> CandidateSignal | None:
    """Fixed-rule 1H trend candidate.

    Entry: close above EMA50 and both 24h and 48h close-to-close momentum positive.
    Exit: close below EMA50 or 24h momentum turns negative.
    Uses completed candles only; backtest fills at the next candle open.
    """
    del inst_id  # Instrument identity does not affect this deterministic rule.
    if len(candles) < 60:
        return None
    closes = [float(row[4]) for row in candles]
    if any(value <= 0 for value in closes[-49:]):
        return None
    ema50 = ema(closes, 50)
    if not ema50:
        return None
    close = closes[-1]
    momentum_24h = close / closes[-25] - 1.0
    momentum_48h = close / closes[-49] - 1.0
    if close > ema50[-1] and momentum_24h > 0 and momentum_48h > 0:
        return CandidateSignal("BUY")
    if close < ema50[-1] or momentum_24h < 0:
        return CandidateSignal("SELL")
    return CandidateSignal("HOLD")
