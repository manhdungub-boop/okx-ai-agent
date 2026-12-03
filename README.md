# OKX Spot Signal Agent — V1

Private, isolated signal-only project. It reads public OKX Spot market data, calculates technical indicators, records paper-trading signals, and can send alerts to Telegram.

## Safety boundaries
- **No authenticated exchange client and no order-placement functionality.**
- Public market-data endpoints only; no account access, deposits, withdrawals, or trading.
- Paper signal journal only. Signals are informational, not investment advice.
- No Cloudflare deployment or production changes are part of this branch.
- Telegram credentials are environment variables and must never be committed.

## Scope
- Universe: active OKX Spot-USDT instruments whose OKX `instCategory` is `1` (Crypto); stock, commodity, forex, bond, unknown-category, stablecoin-base, and leveraged-token pairs are excluded.
- Each scan ranks the eligible universe by 24-hour quote volume and processes up to 100 markets per cycle (default). The current live universe is smaller than this, so all eligible markets are scanned each cycle; if the exchange grows beyond the batch size, the scanner rotates through the ranked list.
- Timeframe: 1H.
- Indicators: EMA(20/50), RSI(14), MACD(12/26/9), ATR(14).
- Signal labels: BUY / SELL / HOLD / NO_TRADE. SELL is an exit/watch signal only; it never submits an order.
- Telegram is optional until `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are configured.

## Run locally (Python 3.11+)
```bash
cp .env.example .env
# Fill Telegram settings only if you want Telegram notifications.
python agent.py --once
python -m unittest -v
```

The program reads simple `.env` key/value entries without third-party packages. Do not commit your real `.env`.

## Configuration
- `BATCH_SIZE`: symbols analyzed per run (default 100).
- `MIN_QUOTE_VOLUME_USDT`: minimum 24h quote volume (default 1000000).
- `PAPER_INITIAL_USDT`: paper ledger reference balance (default 1000).
- `PAPER_LEDGER_PATH`: local ledger path (default `data/paper_ledger.json`).
- `PAPER_ALLOCATION_PCT`: maximum cash allocation per new paper position (default 10%).
- `PAPER_FEE_RATE` / `PAPER_SLIPPAGE_RATE`: simulated costs (defaults 0.10% / 0.05%).
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`: optional Telegram delivery.

## Telegram setup (one-time)
1. Create a bot with Telegram's official BotFather and obtain its bot token.
2. Start a private chat with the bot and obtain the destination chat ID using Telegram's bot API update flow.
3. In this private GitHub repository, open **Settings → Secrets and variables → Actions → New repository secret**.
4. Add exactly `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Never paste either secret into source files, issues, or chat messages.
5. After saving both secrets, the next push to this feature branch runs one market scan. Telegram receives only generated BUY / SELL / NO_TRADE alerts; it is not a guaranteed test ping.

The workflow sends a Telegram connectivity test on each feature-branch run. The scanner sends generated alerts separately. Missing Telegram secrets cause the connectivity test to fail closed rather than silently reporting success.

## Paper-state persistence
The feature-branch workflow restores the previous `data/` state from GitHub Actions cache before scanning and saves it only after a successful run. This preserves the simulated cash balance, open positions, signal journal, and scan rotation across ordinary workflow runs without committing trading data to the repository. GitHub may evict caches, and cache retention is not a durable database; the downloadable journal artifact is also retained for 7 days. Inspect the artifact periodically and do not treat cache persistence as guaranteed long-term storage.

The workflow is intentionally limited to push-triggered runs on this feature branch. GitHub scheduled workflows run from the default branch, so a recurring schedule is not enabled while this work remains isolated from `main`.

## Limitations / release gates
This first increment is a research prototype, not a validated strategy. Before relying on signals, add historical backtesting with fees/slippage, out-of-sample evaluation, drawdown/expectancy/profit-factor reporting, and at least 30 paper-trading sessions. The paper ledger simulates long-only Spot BUY/SELL fills, deducts configurable fees and slippage, and tracks cash, open positions, and realized PnL. SELL closes an existing paper position only. It never places exchange orders.

Public API availability, response schema, and rate limits can change. Handle failures conservatively and do not interpret missing data as a signal.
