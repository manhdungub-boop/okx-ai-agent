# Hybrid Spot/Futures Paper Research — 2026-12-03

## Decision

**NO PROMOTION — remain research/Paper only.** The current hybrid trend hypothesis does not meet the predeclared research gate. It is not approved for OKX Demo execution or real-money trading.

## Scope and method

- Repository: `manhdungub-boop/okx-ai-agent`
- Branch: `feature/spot-signal-paper-telegram-v1`
- Instruments: BTC-USDT, ETH-USDT, SOL-USDT spot signals paired with USDT-margined perpetual short signals.
- Data: OKX public 4H OHLCV history, 900 completed candles requested per instrument.
- Funding: OKX public realized funding-rate history; backtest restricted to the available funding-history overlap, 2026-09-02 through 2026-12-03. 276 settlement events were available per instrument.
- Indicator warm-up: 200 candles before the evaluated entry period.
- Execution simulation: signal on a completed candle, entry at the next candle open; conservative stop-first handling when stop and target are both touched in one OHLC candle.
- Assumptions: initial equity 1,000 USDT, 0.10% fee per fill, 0.05% slippage per fill, risk budget 0.25% of equity per trade, maximum notional 10% of equity, leverage 1x.
- Funding convention: positive funding is received by short perpetual positions; negative funding is paid by shorts.
- Three chronological walk-forward windows; no parameter optimization.

## Results

| Instrument | Trades | Net PnL (USDT) | Net return | Profit factor | Max drawdown |
|---|---:|---:|---:|---:|---:|
| BTC-USDT | 11 | +0.7865 | +0.0787% | 1.0483 | 0.7979% |
| ETH-USDT | 15 | -6.4565 | -0.6457% | 0.7518 | 0.9935% |
| SOL-USDT | 14 | -15.0856 | -1.5086% | 0.4862 | 1.6090% |

### Walk-forward net PnL by window

| Instrument | Window 1 | Window 2 | Window 3 |
|---|---:|---:|---:|
| BTC-USDT | -0.499 USDT | -2.365 USDT | +6.275 USDT |
| ETH-USDT | -5.235 USDT | -4.760 USDT | +3.513 USDT |
| SOL-USDT | -13.460 USDT | +3.832 USDT | -5.984 USDT |

Each window is independently simulated from 1,000 USDT; window PnLs are not compounded across windows.

## Research gate

- Minimum 30 trades per instrument: **FAIL** (11–15 trades).
- Positive net PnL after modeled fees, slippage and realized funding: **BTC PASS; ETH FAIL; SOL FAIL**.
- Profit factor above 1: **BTC PASS marginally; ETH FAIL; SOL FAIL**.
- Maximum drawdown no more than 5%: **PASS** for all three in this sample.
- All three walk-forward windows positive: **FAIL** for all three.
- Promotion candidate: **NONE**.

## Limitations

- Funding-history availability limited the evaluated trade period; the 200 earlier candles were indicator warm-up only.
- OHLC data cannot reconstruct the intrabar path; stop-first tie handling is conservative but not a full order-book execution model.
- Variable spread, market impact, partial fills, latency, liquidation mechanics, taxes and borrow costs are not modeled.
- Results are historical research estimates and do not imply future profitability.

## Safety state

- `execution_enabled=false`
- No account endpoints or credentials used by the research evaluator.
- No orders placed.
- Production remains unchanged; no merge or deployment authorized.
