# OKX Spot Signal Agent — V1

Private, isolated signal-only project. It reads public OKX Spot market data, calculates technical indicators, records paper-trading signals, and can send alerts to Telegram.

## Safety boundaries
- **No authenticated exchange client and no order-placement functionality.**
- Public market-data endpoints only; no account access, deposits, withdrawals, or trading.
- Paper signal journal and historical simulation only. Signals are informational, not investment advice.
- No Cloudflare deployment or production changes are part of this branch.
- Telegram credentials are environment variables and must never be committed.

## Operational scope: OKX Spot only
- The growth/paper scanner uses OKX Spot-USDT crypto markets only. It does not connect to Binance, Bybit, Bitget, Gate.io, KuCoin, or MEXC.
- Perpetual, futures, funding-rate, and hybrid research modules are not part of the operational Spot strategy and must not be used to trigger Spot entries.
- No leverage, margin borrowing, short selling, withdrawals, transfers, or live orders.
- `PAPER_ALLOW_BUYS=false` remains the default. Paper BUY simulation requires an explicit environment override and still never sends an exchange order.

## Conservative paper risk policy
- Risk budget per virtual trade: 0.25% of estimated paper equity.
- Maximum simultaneous virtual positions: 2.
- Maximum notional per position: 10% of equity.
- Maximum gross exposure: 20% of equity.
- Daily loss stop: 1%; peak-to-trough drawdown stop: 5%.
- Invalid, stale, or missing position marks block new entries (fail closed).
- These are simulation limits, not a promise of profit or authorization for real-money trading.

## Scope
- Universe: active OKX Spot-USDT instruments whose OKX `instCategory` is `1` (Crypto); stock, commodity, forex, bond, unknown-category, stablecoin-base, and leveraged-token pairs are excluded.
- Each live scan ranks the eligible universe by 24-hour quote volume and processes up to 100 markets per cycle (default).
- Timeframe: 1H.
- Indicators: EMA(20/50), RSI(14), MACD(12/26/9), ATR(14).
- Signal labels: BUY / SELL / HOLD / NO_TRADE. SELL is an exit/watch signal only; it never submits an order.
- Telegram alerts require `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.

## Historical backtest and chronological stability checks
`backtest.py` downloads completed 1H candles from OKX public historical market data, calculates signals using data available at each candle close, and fills at the next candle open. It includes configurable fees and slippage, 10% cash allocation by default, and reports total return, realized/unrealized PnL, win rate, profit factor, expectancy, and maximum drawdown.

`walk_forward.py` evaluates three consecutive 30-day hourly windows over 2,220 candles. `strategy_lab.py` compares five fixed, explainable candidates (existing EMA/RSI/MACD baseline, trend pullback, Donchian breakout, Bollinger mean reversion, and MACD regime cross) across BTC/ETH/SOL Spot with chronological windows, base/stressed fees, and a matched buy-and-hold comparator. It does not optimize parameters or automatically promote a candidate. Each evaluation window has 60 immediately preceding candles for indicator warm-up. It also reports the full continuous period. No strategy thresholds are tuned on these windows. CI runs BTC-USDT, ETH-USDT, and SOL-USDT independently. Each period also includes a buy-and-hold baseline using the same initial balance, 10% allocation, entry/exit fee and slippage assumptions. The report shows excess return versus that baseline. This is a simple return comparator, not a risk-matched portfolio benchmark.

Run locally:
```bash
cp .env.example .env
python agent.py --once
python -m unittest -v
```
The program uses only Python standard-library modules. Never commit your real `.env`.

## Configuration
- `BATCH_SIZE`: symbols analyzed per live scan (default 100).
- `MIN_QUOTE_VOLUME_USDT`: minimum 24h quote volume (default 1000000).
- `PAPER_INITIAL_USDT`: paper ledger reference balance (default 1000).
- `PAPER_LEDGER_PATH`: local ledger path (default `data/paper_ledger.json`).
- `PAPER_ALLOW_BUYS`: defaults to `false`; set `true` only for isolated virtual-trade simulation.
- `PAPER_RISK_PER_TRADE_PCT`, `PAPER_MAX_OPEN_POSITIONS`, `PAPER_MAX_POSITION_PCT`, `PAPER_MAX_GROSS_EXPOSURE_PCT`: paper portfolio exposure controls.
- `PAPER_MAX_DAILY_LOSS_PCT` / `PAPER_MAX_DRAWDOWN_PCT`: fail-closed paper risk stops.
- `PAPER_FEE_RATE` / `PAPER_SLIPPAGE_RATE`: simulated costs (defaults 0.10% / 0.05%).
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`: GitHub Actions secrets; never store in source.

## Paper-session accounting and observation gate
Each successful full-universe scan is recorded as at most one completed Paper session per UTC calendar day. A partial scan with any failed market request is not counted. Repeated pushes or scans on the same UTC day cannot inflate the count. The ledger reports distinct completed days against a 30-day observation target; this is an evidence-collection gate only and does not authorize live trading.

A separate scheduler controller on the repository default branch runs a daily public OKX Spot scan. It is a scheduled observation job, not continuous 24/7 execution. GitHub Actions cache and artifacts are not a durable database.

## Release gates
Before considering any real-money trading: evaluate multiple Spot assets and market regimes, out-of-sample periods, at least 30 distinct completed UTC-day paper sessions, at least 30 closed trades per strategy, positive net expectancy and profit factor >= 1.20 after fees/slippage, max drawdown <= 5%, every walk-forward window positive, stress tests, duplicate-order protection, state recovery, emergency stop, reconciliation, audit log, and rollback. Historical results alone do not qualify a strategy for live trading. The strategy lab can only label a strategy as a candidate for further Paper observation; it cannot authorize Demo or Live. No live-trading capability is implemented.
