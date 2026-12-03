# Hybrid Paper Portfolio Engine

## Purpose
This module combines independent Spot LONG and USDT-M perpetual SHORT paper candidates into one deterministic portfolio simulation. It is research-only and has no OKX client, account endpoint, credential access, or order submission code.

## Execution assumptions
- A signal is evaluated on a completed candle; entry is simulated at the next candle open.
- Multiple instruments must have identical candle timestamps. Misaligned markets are rejected rather than silently synchronized.
- Fixed 0.10% fee per fill and 0.05% adverse slippage per fill by default.
- Positive perpetual funding is paid by longs and received by shorts; negative funding reverses the cashflow.
- Funding is booked only at supplied settlement timestamps while the position is open.
- Stop-loss takes precedence when stop and target both touch within one OHLC candle.
- Any remaining position is marked closed at final candle close.

## Portfolio risk limits
- Risk budget no more than 0.25% equity per entry.
- Position notional no more than 10% equity.
- Maximum two simultaneous positions.
- Daily equity stop 1%; weekly equity stop 3%.
- Leverage modeled at 1x; no compounding leverage, martingale, or averaging down.

## Input contract
- `candles_by_instrument`: mapping instrument to chronological dictionaries with timestamp (milliseconds), open, high, low, close, volume.
- `signals_by_instrument`: mapping instrument to {completed_candle_index: {side: LONG|SHORT, stop_distance: positive number, strategy: optional label}}.
- `funding_events_by_instrument`: optional mapping instrument to sorted or unsorted {timestamp, rate} settlement events.

## Outputs
The report contains a chronological ledger (ENTRY, EXIT, FUNDING, SKIP), equity curve, closed-trade count, win rate, profit factor, drawdown, fee and funding totals, and explicit safety state.

## Limitations
This is a deterministic OHLC paper simulator, not a fill-quality model. It does not model order-book depth, variable spread, market impact, partial fills, latency, liquidation, taxes or funding estimation between settlement events. A passing unit test does not establish strategy profitability. The existing hybrid research results have not passed promotion criteria; this engine cannot authorize Demo or Live orders.

## Safety
`execution_enabled=false`, `orders_submitted=0`, `account_api_used=false`, and `withdrawals_enabled=false`. Production remains unchanged.
