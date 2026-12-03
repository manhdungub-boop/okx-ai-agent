"""Research-only regime-aware strategy selector; never places orders."""
from __future__ import annotations
from dataclasses import dataclass
import math
from agent import calculate_atr, ema
from strategies.time_series_momentum import time_series_momentum_signal
from strategies.mean_reversion import mean_reversion_signal
from strategies.donchian_breakout import donchian_breakout_signal

@dataclass
class RegimeDecision:
    regime: str
    strategy: str
    action: str
    atr_pct: float
    trend_gap_pct: float
    ema50_slope_pct: float
    reason: str
    execution_enabled: bool = False

def classify_regime(candles: list[list[str]]) -> tuple[str, float, float, float]:
    if len(candles) < 65:
        return "INSUFFICIENT_DATA", 0.0, 0.0, 0.0
    closes=[float(row[4]) for row in candles]
    price=closes[-1]
    if not math.isfinite(price) or price <= 0:
        return "INVALID_DATA", 0.0, 0.0, 0.0
    e20,e50=ema(closes,20),ema(closes,50)
    atr=calculate_atr(candles,14)
    if not e20 or not e50 or atr is None:
        return "INSUFFICIENT_DATA", 0.0, 0.0, 0.0
    atr_pct=atr/price
    trend_gap_pct=(e20[-1]/e50[-1])-1.0
    # EMA arrays start at different warm-up indices; compare EMA50 now vs 12 bars ago.
    ema50_slope_pct=(e50[-1]/e50[-13])-1.0 if len(e50)>=13 else 0.0
    if not all(math.isfinite(x) for x in (atr_pct,trend_gap_pct,ema50_slope_pct)):
        return "INVALID_DATA",0.0,0.0,0.0
    if atr_pct >= 0.05:
        regime="HIGH_VOLATILITY"
    elif trend_gap_pct >= 0.002 and ema50_slope_pct >= 0.001:
        regime="UPTREND"
    elif trend_gap_pct <= -0.002 and ema50_slope_pct <= -0.001:
        regime="DOWNTREND"
    else:
        regime="RANGE"
    return regime,atr_pct,trend_gap_pct,ema50_slope_pct

def route_signal(inst_id: str, candles: list[list[str]]) -> RegimeDecision:
    regime,atr_pct,gap,slope=classify_regime(candles)
    if regime in {"INSUFFICIENT_DATA","INVALID_DATA","HIGH_VOLATILITY"}:
        return RegimeDecision(regime,"NONE","NO_TRADE",atr_pct,gap,slope,
                              "Insufficient/invalid data or volatility above the conservative research threshold")
    if regime=="UPTREND":
        momentum=time_series_momentum_signal(inst_id,candles)
        breakout=donchian_breakout_signal(inst_id,candles)
        chosen=breakout if breakout and breakout.action=="BUY" else momentum
        strategy="donchian_breakout" if chosen is breakout else "time_series_momentum"
        action=chosen.action if chosen else "HOLD"
        reason="Trend regime: prefer confirmed breakout, otherwise use fixed-rule momentum"
    elif regime=="RANGE":
        chosen=mean_reversion_signal(inst_id,candles)
        strategy="mean_reversion"
        action=chosen.action if chosen else "HOLD"
        reason="Range regime: mean-reversion candidate only"
    else:
        strategy="risk_off"
        action="SELL"
        reason="Downtrend regime: no new long entries; SELL is exit-watch only"
    return RegimeDecision(regime,strategy,action,atr_pct,gap,slope,reason)
