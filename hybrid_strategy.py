#!/usr/bin/env python3
"""Research-only hybrid Spot/Futures signal engine. It never connects to accounts or places orders."""
from __future__ import annotations

import math
from typing import Any, Iterable

DEFAULT_CONFIG = {
    "risk_per_trade": 0.0025,
    "max_notional_fraction": 0.10,
    "atr_stop_multiple": 1.5,
    "minimum_stop_fraction": 0.005,
    "volume_confirmation": 1.10,
}


def _number(value: Any, field: str) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be numeric") from None
    if not math.isfinite(result):
        raise ValueError(f"{field} must be finite")
    return result


def _ema(values: list[float], period: int) -> list[float]:
    alpha = 2.0 / (period + 1.0)
    out = [values[0]]
    for value in values[1:]:
        out.append(alpha * value + (1.0 - alpha) * out[-1])
    return out


def _rsi(values: list[float], period: int = 14) -> float:
    changes = [b - a for a, b in zip(values, values[1:])]
    sample = changes[-period:]
    gains = sum(max(x, 0.0) for x in sample) / period
    losses = sum(max(-x, 0.0) for x in sample) / period
    if losses == 0:
        return 100.0 if gains > 0 else 50.0
    return 100.0 - 100.0 / (1.0 + gains / losses)


def _atr(candles: list[dict[str, Any]], period: int = 14) -> float:
    true_ranges = []
    previous_close = _number(candles[0]["close"], "close")
    for candle in candles[1:]:
        high = _number(candle["high"], "high")
        low = _number(candle["low"], "low")
        close = _number(candle["close"], "close")
        true_ranges.append(max(high - low, abs(high - previous_close), abs(low - previous_close)))
        previous_close = close
    if len(true_ranges) < period:
        raise ValueError(f"at least {period + 1} candles are required")
    return sum(true_ranges[-period:]) / period


def _validate_candles(candles: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = list(candles)
    if len(rows) < 200:
        raise ValueError("at least 200 candles are required for EMA200")
    for row in rows:
        for field in ("high", "low", "close", "volume"):
            _number(row[field], field)
        if _number(row["high"], "high") < _number(row["low"], "low"):
            raise ValueError("candle high cannot be below low")
        if _number(row["close"], "close") <= 0 or _number(row["volume"], "volume") < 0:
            raise ValueError("close must be positive and volume non-negative")
    return rows


def evaluate_hybrid_signal(
    candles: Iterable[dict[str, Any]],
    equity_usdt: float,
    config: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Return a conservative Spot/Futures decision and paper-only risk sizing."""
    rows = _validate_candles(candles)
    cfg = {**DEFAULT_CONFIG, **(config or {})}
    equity = _number(equity_usdt, "equity_usdt")
    if equity <= 0:
        raise ValueError("equity_usdt must be positive")
    for key in ("risk_per_trade", "max_notional_fraction", "atr_stop_multiple",
                "minimum_stop_fraction", "volume_confirmation"):
        cfg[key] = _number(cfg[key], key)
    if not 0 < cfg["risk_per_trade"] <= 0.01:
        raise ValueError("risk_per_trade must be in (0, 0.01]")
    if not 0 < cfg["max_notional_fraction"] <= 1:
        raise ValueError("max_notional_fraction must be in (0, 1]")
    if cfg["atr_stop_multiple"] <= 0 or cfg["minimum_stop_fraction"] <= 0:
        raise ValueError("stop parameters must be positive")

    closes = [_number(row["close"], "close") for row in rows]
    volumes = [_number(row["volume"], "volume") for row in rows]
    ema20, ema50, ema200 = _ema(closes, 20), _ema(closes, 50), _ema(closes, 200)
    fast, slow = _ema(closes, 12), _ema(closes, 26)
    macd = [a - b for a, b in zip(fast, slow)]
    macd_signal = _ema(macd, 9)
    rsi = _rsi(closes)
    atr = _atr(rows)
    price = closes[-1]
    volume_base = sum(volumes[-21:-1]) / 20.0
    volume_ratio = volumes[-1] / volume_base if volume_base > 0 else 0.0
    bullish_stack = ema20[-1] > ema50[-1] > ema200[-1] and price > ema20[-1]
    bearish_stack = ema20[-1] < ema50[-1] < ema200[-1] and price < ema20[-1]
    volume_ok = volume_ratio >= cfg["volume_confirmation"]
    long_momentum = 52 <= rsi <= 70 and macd[-1] > macd_signal[-1]
    short_momentum = 30 <= rsi <= 48 and macd[-1] < macd_signal[-1]

    if bullish_stack and long_momentum and volume_ok:
        regime, strategy, side = "TREND_UP", "SPOT_LONG", "LONG"
    elif bearish_stack and short_momentum and volume_ok:
        regime, strategy, side = "TREND_DOWN", "FUTURES_SHORT", "SHORT"
    else:
        regime, strategy, side = "UNCLEAR_OR_RANGE", "NO_TRADE", "FLAT"

    stop_distance = max(atr * cfg["atr_stop_multiple"], price * cfg["minimum_stop_fraction"])
    risk_budget = equity * cfg["risk_per_trade"]
    max_notional = equity * cfg["max_notional_fraction"]
    quantity = min(risk_budget / stop_distance, max_notional / price) if side != "FLAT" else 0.0
    stop_price = price - stop_distance if side == "LONG" else (
        price + stop_distance if side == "SHORT" else None
    )
    take_profit = price + 2.0 * stop_distance if side == "LONG" else (
        price - 2.0 * stop_distance if side == "SHORT" else None
    )
    return {
        "regime": regime,
        "strategy": strategy,
        "side": side,
        "instrument_scope": "SPOT" if strategy == "SPOT_LONG" else (
            "USDT_M_PERPETUAL" if strategy == "FUTURES_SHORT" else "NONE"
        ),
        "indicators": {
            "close": price, "ema20": ema20[-1], "ema50": ema50[-1],
            "ema200": ema200[-1], "rsi14": rsi, "macd": macd[-1],
            "macd_signal": macd_signal[-1], "atr14": atr,
            "volume_ratio": volume_ratio,
        },
        "risk": {
            "equity_usdt": equity, "risk_budget_usdt": risk_budget,
            "max_notional_usdt": max_notional, "stop_distance": stop_distance,
            "quantity": quantity, "notional_usdt": quantity * price,
            "stop_price": stop_price, "take_profit_2r": take_profit,
            "leverage": 1,
        },
        "checks": {
            "trend_confirmed": bullish_stack if side == "LONG" else (
                bearish_stack if side == "SHORT" else False
            ),
            "momentum_confirmed": long_momentum if side == "LONG" else (
                short_momentum if side == "SHORT" else False
            ),
            "volume_confirmed": volume_ok,
            "risk_sized": quantity > 0 if side != "FLAT" else True,
        },
        "status": "PAPER_SIGNAL" if side != "FLAT" else "NO_TRADE",
        "execution_enabled": False,
        "account_api_used": False,
        "limitations": [
            "Indicator rules are hypotheses requiring out-of-sample validation.",
            "No fees, slippage, funding, basis, market impact or liquidation simulation is included here.",
            "Signals are not profitability evidence and do not place orders.",
        ],
    }


def main() -> int:
    import argparse
    import json
    from pathlib import Path

    parser = argparse.ArgumentParser(description="Evaluate a saved OHLCV JSON candle list")
    parser.add_argument("input", help="JSON file containing a list of OHLCV candle objects")
    parser.add_argument("--equity-usdt", type=float, default=1000.0)
    parser.add_argument("--output", default="data/hybrid_signal.json")
    args = parser.parse_args()
    candles = json.loads(Path(args.input).read_text(encoding="utf-8"))
    result = evaluate_hybrid_signal(candles, args.equity_usdt)
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("regime", "strategy", "side", "status", "execution_enabled")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
