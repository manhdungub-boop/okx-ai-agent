# Conditional OKX Live Trading Architecture

## Current decision
Live orders remain disabled. The user has authorized design of conditional live-order capability, but the current research evidence does not qualify any strategy. BTC is marginally positive on a small sample; ETH and SOL are negative; walk-forward stability and trade-count gates fail.

## Strategy router
1. Trend up: Spot LONG only when higher-timeframe trend, momentum, volume, liquidity and spread checks agree.
2. Trend down: USDT-M perpetual SHORT only when trend, momentum, volume, funding, basis and margin checks agree.
3. Range: Mean Reversion only after a separately validated range-regime model; otherwise NO_TRADE.
4. Breakout: trade in breakout direction only after completed-candle confirmation, volume expansion and retest/volatility checks.
5. Conflicting signals, stale data, missing funding/basis, abnormal spread, uncertain position state or API errors => NO_TRADE.
Strategies are evaluated individually and as a portfolio; one strategy cannot offset another strategy failing its own promotion gate.

## Hard risk limits
- Risk budget at most 0.25% of current equity per trade, including stop distance and estimated execution costs.
- Position notional at most 10% of equity per position.
- Initial leverage 1x; isolated margin only.
- Maximum two concurrent positions, subject to portfolio correlation checks.
- Daily loss stop 1%; weekly loss stop 3%.
- Mandatory protective stop; 2R target is a research reference, not a guarantee.
- No martingale, averaging down, unbounded grid, cross-margin or automatic leverage increase.
- Withdrawals and transfers remain disabled.

## Conjunctive live eligibility gates
1. At least 30 distinct completed Paper Trading days with complete scans and recoverable state.
2. At least 30 independently closed trades per promoted strategy.
3. Positive out-of-sample net return after fees, spread/slippage, funding, basis and stress scenarios.
4. Stress profit factor at least 1.20 and maximum portfolio drawdown at most 5%.
5. All three chronological walk-forward windows positive; no tuning on evaluation windows.
6. Successful OKX Demo end-to-end tests for entry, protective stop, take-profit, partial fill, cancel/replace, restart/reconciliation and emergency stop.
7. Market data, funding, basis, liquidity and account position state validated immediately before every order.
8. Idempotent client order IDs, duplicate-order protection, position reconciliation, immutable audit logs, alerting and tested kill switch.
9. Recovery and rollback verified; no Production change until separate release approval.
10. Explicit operator approval and separately enabled live runtime switch. No credentials in repository source.

## Gate implementation
live_trading_gate.py is a deterministic, fail-closed evidence gate. It does not connect to OKX, read API credentials, enable execution or submit orders. A positive result only means supplied evidence satisfies this policy; a separately reviewed order adapter and deployment approval are still required.

## Current known status
- Latest hybrid backtest: BTC +0.0787% (11 trades), ETH -0.6457% (15 trades), SOL -1.5086% (14 trades).
- Walk-forward windows are not all positive for any of the three assets.
- No strategy qualifies for promotion.
- OKX Demo end-to-end order execution has not been confirmed.
- Live runtime switch remains OFF; no Production deployment or real order is authorized by this research branch.