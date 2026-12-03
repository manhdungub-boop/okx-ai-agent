# Hybrid Regime Router — Research Only

`hybrid_regime_router.py` normalizes regime outputs into explicit paper-only actions:
- UPTREND: Spot LONG candidate only when the existing trend/breakout selector returns BUY.
- DOWNTREND: USDT-M perpetual SHORT paper candidate only when EMA50, 24h/48h negative momentum, RSI 30–48 and volume >= 1.10x its prior 20-bar average all agree.
- RANGE: mean-reversion Spot LONG or Spot exit candidate; otherwise NO_TRADE.
- HIGH_VOLATILITY, invalid data, or insufficient history: NO_TRADE.

The router never submits orders, never reads account credentials and never changes runtime execution flags. A Futures short candidate is not an instruction to place a real order. It still requires strategy-level out-of-sample evaluation, realized funding/basis/cost modeling, Demo end-to-end validation and all independent live eligibility gates.

The short RSI band deliberately avoids chasing deeply oversold downtrends. Volume is compared with the previous 20 completed candles. Signals are evaluated only after candle closure by the caller; next-candle execution assumptions belong in the backtest.