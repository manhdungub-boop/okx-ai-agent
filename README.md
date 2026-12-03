# OKX Spot Signal Agent — V1

Private, isolated signal-only project. It reads public OKX Spot market data, calculates technical indicators, records paper-trading signals, and can send alerts to Telegram.

## Safety boundaries
- The existing signal scanner and Paper ledger remain public-data / local-simulation only.
- A separate `demo_execution.py` module is isolated to OKX Demo credentials and hard-codes the `x-simulated-trading: 1` header; it cannot route requests to live trading.
- The Demo CLI exposes read-only authentication and USDT balance validation only. Its capped market-BUY method is disabled unless an explicit Demo-only environment toggle is set, and is not called by CI.
- No live-account credentials, withdrawals, transfers, margin, or futures functionality are implemented.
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
Each successful scan batch is recorded as at most one completed Paper session per UTC calendar day. A partial scan with any failed market request is not counted. Repeated pushes or scans on the same UTC day cannot inflate the count. The ledger reports the number of distinct completed days against a 30-day observation target; this is an evidence-collection gate only and does not authorize live trading.

The 30-session count is not yet active automatically: GitHub scheduled workflows execute from the repository's default branch, while this feature branch remains isolated. Until a separately reviewed scheduler is available without merging this branch, sessions accrue only on days when a successful scan is actually run. Do not manufacture sessions or treat multiple same-day CI runs as separate days.

## Persistence and automation limits
The feature-branch workflow restores/saves `data/` with GitHub Actions Cache and uploads a 7-day artifact. GitHub may evict caches; this is not durable database storage. The workflow runs on pushes to this feature branch. GitHub scheduled workflows run from the default branch, so recurring scheduled scans are not enabled while the project remains isolated from `main`.

## Release gates
Before considering any release: evaluate multiple assets and market regimes, out-of-sample periods, at least 30 paper-trading sessions, drawdown/expectancy/profit factor, duplicate-alert handling, and rollback. Historical results alone do not qualify a strategy for live trading. No live-trading capability is implemented.

## Isolated OKX Demo validation branch

The `feature/okx-demo-execution-v1` branch adds a separate authenticated OKX Demo client. Configure repository Actions secrets `OKX_DEMO_API_KEY`, `OKX_DEMO_SECRET_KEY`, and `OKX_DEMO_PASSPHRASE` using credentials created in Demo Trading only. Never paste credentials into chat or commit them.

Every authenticated request includes `x-simulated-trading: 1`. The branch-push workflow runs unit tests and, only when all three secrets are present, performs a read-only USDT balance check. It does not submit orders. The guarded BUY method has a 25 USDT per-order cap and remains disabled unless `OKX_DEMO_ORDER_WRITES_ENABLED=true`; no workflow currently enables that flag or invokes the method. A successful balance check is not proof that an order has been placed or filled.

This module is experimental and must remain isolated from `main`, Production Workers, DNS, and live trading credentials.

Credential rotation validation: after updating the three Demo-only Actions secrets, a branch-only push re-runs the read-only authentication check. This validation must pass before any Demo order-write test is considered.
