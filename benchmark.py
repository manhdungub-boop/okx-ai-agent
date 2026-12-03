"""Comparable buy-and-hold baseline for OKX Spot backtests."""
from __future__ import annotations

import math
from typing import Any


def buy_and_hold_benchmark(
    candles: list[list[str]],
    initial_balance: float = 1000.0,
    fee_rate: float = 0.001,
    slippage_rate: float = 0.0005,
    allocation_pct: float = 10.0,
    start_index: int = 60,
) -> dict[str, Any]:
    """Buy once at evaluation start and mark to liquidation at the final close.

    Keeps the same cash allocation and entry/exit cost assumptions as the signal
    strategy; uninvested cash remains idle. Candle start_index is the first
    evaluation candle after indicator warm-up.
    """
    if not 0 <= start_index < len(candles) - 1:
        raise ValueError("start_index must leave at least one evaluation candle")
    initial = float(initial_balance)
    fee = float(fee_rate)
    slippage = float(slippage_rate)
    allocation = float(allocation_pct)
    if not math.isfinite(initial) or initial <= 0:
        raise ValueError("initial_balance must be finite and positive")
    if not 0 <= fee < 1 or not 0 <= slippage < 1:
        raise ValueError("fee_rate and slippage_rate must be between 0 and 1")
    if not 0 < allocation <= 100:
        raise ValueError("allocation_pct must be greater than 0 and at most 100")

    entry_open = float(candles[start_index][1])
    final_close = float(candles[-1][4])
    if not math.isfinite(entry_open) or entry_open <= 0 or not math.isfinite(final_close) or final_close <= 0:
        raise ValueError("benchmark prices must be finite and positive")

    budget = initial * allocation / 100.0
    entry_fill = entry_open * (1.0 + slippage)
    quantity = budget / (entry_fill * (1.0 + fee))
    exit_fill = final_close * (1.0 - slippage)
    proceeds = quantity * exit_fill * (1.0 - fee)
    final_equity = initial - budget + proceeds
    return {
        "method": "buy_at_first_evaluation_open_hold_to_final_close",
        "start_index": start_index,
        "end_index": len(candles) - 1,
        "allocation_pct": allocation,
        "entry_price": entry_fill,
        "exit_mark_price": final_close,
        "final_equity_usdt": final_equity,
        "return_pct": (final_equity / initial - 1.0) * 100.0,
        "pnl_usdt": final_equity - initial,
        "fee_rate_per_side": fee,
        "slippage_rate_per_side": slippage,
    }
