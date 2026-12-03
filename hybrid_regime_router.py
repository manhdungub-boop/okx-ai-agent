"""Research-only hybrid regime router. Signals are paper candidates, never orders."""
from __future__ import annotations
from dataclasses import dataclass
import math
from agent import ema, rsi
from strategy_router import classify_regime, route_signal
from strategies.mean_reversion import mean_reversion_signal

@dataclass
class HybridDecision:
    inst_id: str
    regime: str
    strategy: str
    action: str
    side: str
    price: float | None
    rsi14: float | None
    volume_ratio: float | None
    reason: str
    execution_enabled: bool = False

def _validated(candles: list[list[str]]) -> tuple[list[float], list[float]] | None:
    if len(candles) < 65:
        return None
    try:
        closes = [float(row[4]) for row in candles]
        volumes = [float(row[5]) for row in candles]
        highs = [float(row[2]) for row in candles]
        lows = [float(row[3]) for row in candles]
    except (IndexError, TypeError, ValueError):
        return None
    values = closes + volumes + highs + lows
    if any(not math.isfinite(x) for x in values):
        return None
    if any(x <= 0 for x in closes) or any(x < 0 for x in volumes):
        return None
    if any(h < l for h, l in zip(highs, lows)):
        return None
    return closes, volumes

def route_hybrid_signal(inst_id: str, candles: list[list[str]]) -> HybridDecision:
    """Map regimes to explicit paper-only Spot long, Spot exit, or Futures short candidates."""
    validated = _validated(candles)
    if validated is None:
        return HybridDecision(inst_id, "INVALID_OR_INSUFFICIENT_DATA", "NONE", "NO_TRADE", "FLAT", None, None, None,
                              "At least 65 valid completed candles are required; fail closed")
    closes, volumes = validated
    price = closes[-1]
    strength = rsi(closes, 14)
    avg_volume = sum(volumes[-21:-1]) / 20.0
    volume_ratio = volumes[-1] / avg_volume if avg_volume > 0 else 0.0
    regime, atr_pct, _, _ = classify_regime(candles)
    if regime in {"INSUFFICIENT_DATA", "INVALID_DATA", "HIGH_VOLATILITY"}:
        return HybridDecision(inst_id, regime, "NONE", "NO_TRADE", "FLAT", price, strength, volume_ratio,
                              f"Regime blocked; ATR fraction={atr_pct:.6f}")
    if regime == "DOWNTREND":
        ema50 = ema(closes, 50)
        momentum_24h = price / closes[-25] - 1.0
        momentum_48h = price / closes[-49] - 1.0
        confirmed = (ema50 and price < ema50[-1] and momentum_24h < 0 and momentum_48h < 0
                     and strength is not None and 30 <= strength <= 48 and volume_ratio >= 1.10)
        if confirmed:
            return HybridDecision(inst_id, regime, "USDT_M_PERPETUAL_TREND", "FUTURES_SHORT_PAPER", "SHORT",
                                  price, strength, volume_ratio,
                                  "Downtrend, 24h/48h momentum, non-oversold RSI and volume all confirmed; paper candidate only")
        return HybridDecision(inst_id, regime, "USDT_M_PERPETUAL_TREND", "NO_TRADE", "FLAT", price, strength, volume_ratio,
                              "Downtrend detected but short-entry confirmation is incomplete")
    if regime == "RANGE":
        candidate = mean_reversion_signal(inst_id, candles)
        action = candidate.action if candidate else "HOLD"
        if action == "BUY":
            return HybridDecision(inst_id, regime, "MEAN_REVERSION", "SPOT_LONG_PAPER", "LONG", price, strength, volume_ratio,
                                  "Range mean-reversion buy candidate; paper only")
        if action == "SELL":
            return HybridDecision(inst_id, regime, "MEAN_REVERSION", "SPOT_EXIT_PAPER", "EXIT_LONG", price, strength, volume_ratio,
                                  "Mean-reversion exit candidate; paper only")
        return HybridDecision(inst_id, regime, "MEAN_REVERSION", "NO_TRADE", "FLAT", price, strength, volume_ratio,
                              "No complete range setup")
    # UPTREND: reuse the existing fixed-rule trend/breakout selector, but normalize its action.
    candidate = route_signal(inst_id, candles)
    if candidate.action == "BUY":
        return HybridDecision(inst_id, regime, candidate.strategy, "SPOT_LONG_PAPER", "LONG", price, strength, volume_ratio,
                              candidate.reason + "; paper only")
    if candidate.action == "SELL":
        return HybridDecision(inst_id, regime, candidate.strategy, "SPOT_EXIT_PAPER", "EXIT_LONG", price, strength, volume_ratio,
                              candidate.reason + "; exit candidate only")
    return HybridDecision(inst_id, regime, candidate.strategy, "NO_TRADE", "FLAT", price, strength, volume_ratio,
                          candidate.reason)