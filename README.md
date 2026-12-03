# OKX Spot Signal Agent — V1

Private, isolated signal-only project. It reads public OKX Spot market data, calculates technical indicators, records paper-trading signals, and can send alerts to Telegram.

## Safety boundaries
- **No authenticated exchange client and no order-placement functionality.**
- Public market-data endpoints only; no account access, deposits, withdrawals, or trading.
- Paper signal journal and historical simulation only. Signals are informational, not investment advice.
- No Cloudflare deployment or production changes are part of this branch.
- Telegram credentials are environment variables and must never be committed.

## Scope
- Universe: active OKX Spot-USDT instruments whose OKX `instCategory` is `1` (Crypto); stock, commodity, forex, bond, unknown-category, stablecoin-base, and leveraged-token pairs are excluded.
- Each live scan ranks the eligible universe by 24-hour quote volume and processes up to 100 markets per cycle (default).
- Timeframe: 1H.
- Indicators: EMA(20/50), RSI(14), MACD(12/26/9), ATR(14).
- Signal labels: BUY / SELL / HOLD / NO_TRADE. SELL is an exit/watch signal only; it never submits an order.
- Telegram alerts require `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.

## Historical backtest and chronological stability checks
`backtest.py` downloads completed 1H candles from OKX public historical market data, calculates signals using data available at each candle close, and fills at the next candle open. It includes configurable fees and slippage, 10% cash allocation by default, and reports total return, realized/unrealized PnL, win rate, profit factor, expectancy, and maximum drawdown.

`walk_forward.py` evaluates three consecutive 30-day hourly windows over 2,220 candles. Each evaluation window has 60 immediately preceding candles for indicator warm-up. It also reports the full continuous period. No strategy thresholds are tuned on these windows. CI runs BTC-USDT, ETH-USDT, and SOL-USDT independently. Each period also includes a buy-and-hold baseline using the same initial balance, 10% allocation, entry/exit fee and slippage assumptions. The report shows excess return versus that baseline. This is a simple return comparator, not a risk-matched portfolio benchmark.

Run locally:
```bash
python backtest.py --inst-id BTC-USDT --candles 720 --output data/backtest_BTC-USDT.json
python walk_forward.py --inst-id BTC-USDT --candles 2220 --output data/walkforward_BTC-USDT.json
```
These are single-symbol simulations, not a pooled portfolio. They do not include market impact, survivorship-bias correction, spread variability, taxes, or execution latency. Results are sensitive to the selected period and are not evidence of future performance. Chronological windows are stability checks, not proof of predictive edge. Do not optimize parameters on the same periods used for evaluation.

## Run locally (Python 3.11+)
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
- `PAPER_ALLOCATION_PCT`: maximum cash allocation per new paper position (default 10%).
- `PAPER_FEE_RATE` / `PAPER_SLIPPAGE_RATE`: simulated costs (defaults 0.10% / 0.05%).
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`: GitHub Actions secrets; never store in source.

## Paper-session accounting and observation gate
Each successful full-universe scan is recorded as at most one completed Paper session per UTC calendar day. A partial scan with any failed market request is not counted. Repeated pushes or scans on the same UTC day cannot inflate the count. The ledger reports distinct completed days against a 30-day observation target; this is an evidence-collection gate only and does not authorize live trading.

A separate, minimal scheduler controller is present on the repository's default `main` branch in `.github/workflows/daily-paper-scan.yml`. It runs at 08:00 Asia/Ho_Chi_Minh each day and explicitly checks out this feature branch for the scanner code. It does not merge this feature branch into `main`, deploy Production, or enable real trading. Its first manual validation succeeded: 27 unit tests passed, 68/68 markets scanned, and one distinct UTC-day session was recorded. The first scheduled cron execution has not yet been verified; the successful run was manually dispatched.

## Persistence and automation limits
The daily controller stores the paper state using a dedicated GitHub Actions Cache namespace and uploads a 14-day journal artifact. The feature-branch CI has its own cache namespace and a 7-day artifact. GitHub may evict caches; neither cache nor artifact is a durable database. A scheduled run is one scan per day, not continuous 24/7 execution. The daily controller sends Telegram alerts only through configured repository secrets; do not store credentials in source.

## Release gates
Before considering any release: evaluate multiple assets and market regimes, out-of-sample periods, at least 30 distinct completed UTC-day paper sessions, drawdown/expectancy/profit factor, duplicate-alert handling, persistence recovery, and rollback. Historical results alone do not qualify a strategy for live trading. No live-trading capability is implemented.


## Hybrid regime paper scanner (research only)

The isolated hybrid router evaluates uptrend, downtrend, range, and high-volatility regimes. Downtrend short candidates require confirmation from both Spot and the matching live USDT-M perpetual market plus a current public funding rate. The scanner uses public endpoints only and writes a `PAPER_SIGNAL_ONLY` report; it never accesses account endpoints or submits orders.

Run a bounded scan locally:
```bash
python hybrid_paper_scan.py --max-markets 30 --output data/hybrid_paper_scan.json
python -m unittest -v test_strategy_router test_hybrid_regime_router test_hybrid_paper_scan
```

A scanner signal is not a completed Paper trade, a backtest result, or permission to enable live execution. Spread, order-book depth, basis, fees, slippage, portfolio exposure, and protective-order behavior still require separate evaluation before any promotion.
