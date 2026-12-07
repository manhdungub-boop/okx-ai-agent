#!/usr/bin/env python3
"""OKX public-market Spot signal scanner. No authenticated API or order execution."""
from __future__ import annotations
import argparse, json, math, os, time, urllib.parse, urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from paper_sessions import paper_session_gate, record_completed_session
from paper_risk import update_paper_risk_state

BASE_URL = "https://www.okx.com"

class MarketDataError(RuntimeError):
    pass

def load_dotenv(path: str = ".env") -> None:
    p = Path(path)
    if not p.exists(): return
    for raw in p.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line: continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))

def okx_get(endpoint: str, params: dict[str, str] | None = None) -> list[dict[str, Any]]:
    query = urllib.parse.urlencode(params or {})
    url = f"{BASE_URL}{endpoint}" + (f"?{query}" if query else "")
    req = urllib.request.Request(url, headers={"User-Agent": "okx-spot-signal-agent/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as exc:
        raise MarketDataError(f"Public market-data request failed: {exc}") from exc
    if not isinstance(payload, dict):
        raise MarketDataError("Unexpected OKX response: top-level JSON value must be an object")
    if payload.get("code") != "0":
        raise MarketDataError(f"OKX public API rejected request: code={payload.get('code')} msg={payload.get('msg', '')}")
    data = payload.get("data")
    # OKX endpoints return object rows for instruments/tickers and array rows for candles.
    if not isinstance(data, list) or any(
        not isinstance(row, (dict, list)) or isinstance(row, list) and not row
        for row in data
    ):
        raise MarketDataError("Unexpected OKX response: data must be a list of non-empty objects or rows")
    return data

DEFAULT_EXCLUDED_BASES = {
    "USDC", "USDE", "USDP", "DAI", "FDUSD", "TUSD", "PYUSD", "USDG",
    "USDD", "USDS", "USD1", "BUSD", "USTC", "EURT", "EURS", "USDK", "RLUSD"
}

def is_eligible_crypto_spot(item: dict[str, Any], ticker: dict[str, Any], min_volume: float) -> bool:
    """Keep live USDT-quoted crypto Spot markets; exclude non-crypto categories and stablecoin bases."""
    if item.get("state") != "live" or item.get("quoteCcy") != "USDT":
        return False
    # OKX instCategory: 1=Crypto, 3=Stocks, 4=Commodities, 5=Forex, 6=Bonds.
    # Fail closed when category is unavailable rather than mixing asset classes.
    if str(item.get("instCategory", "")) != "1":
        return False
    base = str(item.get("baseCcy") or item.get("instId", "").split("-")[0]).upper()
    excluded = DEFAULT_EXCLUDED_BASES | {
        x.strip().upper() for x in os.getenv("EXCLUDED_BASE_ASSETS", "").split(",") if x.strip()
    }
    if base in excluded or base.endswith(("3L", "3S", "5L", "5S")):
        return False
    raw_volume, raw_last = ticker.get("volCcy24h"), ticker.get("last")
    # bool is a subclass of int in Python; reject it before float() can turn True into 1.0.
    if isinstance(raw_volume, bool) or isinstance(raw_last, bool):
        return False
    try:
        volume, last = float(raw_volume or 0), float(raw_last or 0)
    except (TypeError, ValueError, OverflowError):
        return False
    return last > 0 and volume >= min_volume

def get_spot_market_snapshot() -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Fetch the Spot universe and retain one ticker snapshot for all mark calculations."""
    instruments = okx_get("/api/v5/public/instruments", {"instType": "SPOT"})
    tickers = okx_get("/api/v5/market/tickers", {"instType": "SPOT"})
    ticker_by_id = {
        item["instId"]: item for item in tickers
        if isinstance(item, dict) and isinstance(item.get("instId"), str) and item["instId"]
    }
    min_volume = float(os.getenv("MIN_QUOTE_VOLUME_USDT", "1000000"))
    result = []
    for item in instruments:
        inst_id = item.get("instId", "")
        ticker = ticker_by_id.get(inst_id, {})
        if is_eligible_crypto_spot(item, ticker, min_volume):
            result.append({
                "instId": inst_id,
                "last": float(ticker["last"]),
                "quote_volume": float(ticker["volCcy24h"]),
            })
    return sorted(result, key=lambda x: x["quote_volume"], reverse=True), ticker_by_id

def get_spot_universe() -> list[dict[str, Any]]:
    """Compatibility wrapper returning only eligible markets."""
    return get_spot_market_snapshot()[0]

def get_position_mark_prices(
    inst_ids: set[str], ticker_by_id: dict[str, dict[str, Any]]
) -> dict[str, float]:
    """Read open-position marks from the already-fetched public Spot ticker snapshot."""
    requested = {inst_id for inst_id in inst_ids if isinstance(inst_id, str) and inst_id}
    marks: dict[str, float] = {}
    for inst_id in requested:
        ticker = ticker_by_id.get(inst_id)
        if not isinstance(ticker, dict):
            continue
        raw_price = ticker.get("last")
        if isinstance(raw_price, bool):
            continue
        try:
            price = float(raw_price)
        except (TypeError, ValueError, OverflowError):
            continue
        if math.isfinite(price) and price > 0:
            marks[inst_id] = price
    return marks

def fetch_candles(inst_id: str, limit: int = 120) -> list[list[str]]:
    rows = okx_get("/api/v5/market/candles", {"instId": inst_id, "bar": "1H", "limit": str(limit)})
    # Ignore the still-forming candle to reduce repainting / look-ahead risk.
    closed = [row for row in rows if len(row) > 8 and row[8] == "1"]
    return list(reversed(closed))

def ema(values: list[float], period: int) -> list[float]:
    if len(values) < period: return []
    alpha = 2.0 / (period + 1)
    out = [sum(values[:period]) / period]
    for value in values[period:]: out.append(value * alpha + out[-1] * (1 - alpha))
    return out

def rsi(values: list[float], period: int = 14) -> float | None:
    if len(values) <= period: return None
    changes = [values[i] - values[i-1] for i in range(1, len(values))]
    gains, losses = [max(x, 0.0) for x in changes], [max(-x, 0.0) for x in changes]
    avg_gain, avg_loss = sum(gains[:period])/period, sum(losses[:period])/period
    for i in range(period, len(gains)):
        avg_gain = (avg_gain*(period-1)+gains[i])/period
        avg_loss = (avg_loss*(period-1)+losses[i])/period
    if avg_loss == 0: return 100.0 if avg_gain > 0 else 50.0
    rs = avg_gain / avg_loss
    return 100.0 - 100.0/(1.0+rs)

def calculate_atr(candles: list[list[str]], period: int = 14) -> float | None:
    if len(candles) <= period: return None
    ranges = []
    for i in range(1, len(candles)):
        high, low, prev = float(candles[i][2]), float(candles[i][3]), float(candles[i-1][4])
        ranges.append(max(high-low, abs(high-prev), abs(low-prev)))
    return sum(ranges[-period:])/period

@dataclass
class Signal:
    inst_id: str
    action: str
    price: float
    rsi: float
    ema_fast: float
    ema_slow: float
    macd: float
    atr: float
    reason: str

def analyze(inst_id: str, candles: list[list[str]]) -> Signal | None:
    if len(candles) < 60: return None
    closes = [float(row[4]) for row in candles]
    e20, e50, rv, av = ema(closes,20), ema(closes,50), rsi(closes), calculate_atr(candles)
    if not e20 or not e50 or rv is None or av is None: return None
    e12, e26 = ema(closes,12), ema(closes,26)
    offset = len(e12)-len(e26)
    macd_line = [e12[offset+i]-e26[i] for i in range(len(e26))]
    e9 = ema(macd_line,9)
    hist = macd_line[-1]-e9[-1] if e9 else 0.0
    price, fast, slow = closes[-1], e20[-1], e50[-1]
    if not all(math.isfinite(x) for x in (price,fast,slow,rv,hist,av)): return None
    if fast > slow and price > fast and 50 <= rv <= 68 and hist > 0:
        action, reason = "BUY", "Uptrend and positive momentum; RSI not overbought"
    elif price < fast and fast < slow and rv < 48 and hist < 0:
        action, reason = "SELL", "Downtrend / momentum deterioration; exit-watch only"
    elif rv > 75 or rv < 25:
        action, reason = "NO_TRADE", "Momentum extreme; avoid chasing"
    else:
        action, reason = "HOLD", "No complete setup"
    return Signal(inst_id, action, price, rv, fast, slow, hist, av, reason)

def load_ledger(path: Path, initial: float) -> dict[str, Any]:
    if not path.exists(): return {"cash_usdt": initial, "initial_balance_usdt": initial, "positions": {}, "signals": [], "closed_trades": []}
    try: return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc: raise RuntimeError(f"Paper ledger unreadable: {path}") from exc

def is_new_closed_candle(inst_id: str, candle_timestamp: Any, ledger: dict[str, Any]) -> bool:
    """Return True once per strictly newer completed candle for each instrument."""
    try:
        value = float(candle_timestamp)
    except (TypeError, ValueError):
        raise ValueError("candle timestamp must be a finite integer in milliseconds") from None
    if not math.isfinite(value) or not value.is_integer() or value <= 0:
        raise ValueError("candle timestamp must be a finite integer in milliseconds")
    processed = ledger.setdefault("last_processed_candles", {})
    previous = processed.get(inst_id)
    if previous is not None:
        try:
            previous_value = float(previous)
        except (TypeError, ValueError):
            raise ValueError(f"stored candle timestamp for {inst_id} is invalid") from None
        if not math.isfinite(previous_value) or not previous_value.is_integer():
            raise ValueError(f"stored candle timestamp for {inst_id} is invalid")
        if value <= previous_value:
            return False
    processed[inst_id] = int(value)
    return True


def is_fresh_closed_candle(
    candle_timestamp: Any,
    max_age_minutes: float = 120.0,
    now_ms: int | None = None,
) -> bool:
    """Reject closed 1H candles older than the configured post-close freshness window."""
    try:
        raw_timestamp = float(candle_timestamp)
        max_age = float(max_age_minutes)
        current_ms = float(now_ms if now_ms is not None else time.time() * 1000)
    except (TypeError, ValueError, OverflowError):
        return False
    if (not all(math.isfinite(x) for x in (raw_timestamp, max_age, current_ms))
            or raw_timestamp <= 0 or not raw_timestamp.is_integer()
            or max_age <= 0 or max_age > 24 * 60
            or current_ms <= 0):
        return False
    # OKX 1H candle timestamps identify candle open; freshness starts at close.
    age_ms = current_ms - (raw_timestamp + 60 * 60 * 1000)
    return age_ms >= -5 * 60 * 1000 and age_ms <= max_age * 60 * 1000


def record_signal(s: Signal, ledger: dict[str, Any], candle_timestamp: int | None = None) -> None:
    ledger["signals"].append({
        "time": datetime.now(timezone.utc).isoformat(), "instId": s.inst_id,
        "candle_timestamp": candle_timestamp,
        "action": s.action, "reference_price": s.price, "rsi14": round(s.rsi,2),
        "ema20": s.ema_fast, "ema50": s.ema_slow, "macd_histogram": s.macd,
        "atr14": s.atr, "reason": s.reason, "execution": "PAPER_SIGNAL_ONLY"
    })

def update_atr_trailing_stop(position: dict[str, Any], close_price: float, current_atr: float) -> bool:
    """Raise a paper position stop after +1 entry ATR; never loosen an existing stop."""
    try:
        entry = float(position.get("entry_price", 0.0))
        entry_atr = float(position.get("atr_at_entry", 0.0))
        current_atr = float(current_atr)
        close_price = float(close_price)
        existing_stop = float(position.get("stop_price", 0.0) or 0.0)
    except (TypeError, ValueError, OverflowError):
        return False
    if not all(math.isfinite(x) for x in (entry, entry_atr, current_atr, close_price, existing_stop)):
        return False
    if entry <= 0 or entry_atr <= 0 or current_atr <= 0 or close_price <= 0:
        return False
    if close_price < entry + entry_atr:
        return False
    candidate = close_price - 2.5 * current_atr
    if not math.isfinite(candidate) or candidate <= 0:
        return False
    new_stop = max(existing_stop, candidate)
    if new_stop > existing_stop:
        position["stop_price"] = new_stop
        position["trailing_stop_active"] = True
        return True
    return False

def apply_paper_trade(s: Signal, ledger: dict[str, Any]) -> str | None:
    """Simulate long-only Spot fills with conservative fee/slippage; never contacts exchange."""
    positions = ledger.setdefault("positions", {})
    ledger.setdefault("closed_trades", [])
    cash = float(ledger.get("cash_usdt", ledger.get("paper_reference_balance_usdt", 1000.0)))
    fee_rate = float(os.getenv("PAPER_FEE_RATE", "0.001"))
    slippage = float(os.getenv("PAPER_SLIPPAGE_RATE", "0.0005"))
    allocation_pct = min(max(float(os.getenv("PAPER_ALLOCATION_PCT", "10")), 0.0), 100.0)
    risk_pct = min(max(float(os.getenv("PAPER_RISK_PER_TRADE_PCT", "0.5")), 0.0), 2.0)
    max_position_pct = min(max(float(os.getenv("PAPER_MAX_POSITION_PCT", "10")), 0.0), 100.0)
    max_gross_pct = min(max(float(os.getenv("PAPER_MAX_GROSS_EXPOSURE_PCT", "30")), 0.0), 100.0)

    # Enforce the position's initial ATR stop on every fresh closed-candle signal,
    # not only when the strategy independently emits SELL. Legacy positions without
    # stored ATR metadata remain unchanged rather than receiving a guessed stop.
    if s.inst_id in positions:
        pos = positions[s.inst_id]
        entry_price = float(pos.get("entry_price", 0.0))
        stored_stop = float(pos.get("stop_price", 0.0) or 0.0)
        if stored_stop <= 0 and entry_price > 0 and float(pos.get("atr_at_entry", 0.0) or 0.0) > 0:
            stored_stop = entry_price - 2.0 * float(pos["atr_at_entry"])
        if stored_stop > 0 and math.isfinite(stored_stop) and s.price <= stored_stop:
            # If price gaps through the stop, simulate at the worse observed price.
            exit_reference = min(s.price, stored_stop)
            fill = exit_reference * (1.0 - slippage)
            proceeds = float(pos["quantity"]) * fill
            fee = proceeds * fee_rate
            net = proceeds - fee
            invested = float(pos["quantity"]) * entry_price + float(pos.get("entry_fee", 0.0))
            pnl = net - invested
            ledger["cash_usdt"] = cash + net
            positions.pop(s.inst_id)
            ledger["closed_trades"].append({
                "instId": s.inst_id, "closed_at": datetime.now(timezone.utc).isoformat(),
                "quantity": pos["quantity"], "entry_price": entry_price,
                "exit_price": fill, "pnl_usdt": pnl, "exit_fee": fee,
                "exit_reason": "ATR_INITIAL_STOP",
            })
            return f"PAPER ATR STOP {s.inst_id}: qty={pos['quantity']:.8g}, fill={fill:.8g}, realized PnL={pnl:.6g} USDT"

        # Evaluate the existing stop first; only then ratchet the stop for the next
        # completed 1H candle, avoiding a retroactive same-candle trigger.
        update_atr_trailing_stop(pos, s.price, s.atr)

    allow_buys = os.getenv("PAPER_ALLOW_BUYS", "false").strip().lower() in {"1", "true", "yes", "on"}
    if s.action == "BUY" and not allow_buys:
        return f"PAPER BUY BLOCKED {s.inst_id}: PAPER_ALLOW_BUYS is disabled; signal recorded only"

    risk_state = ledger.get("risk_state", {})
    if s.action == "BUY" and risk_state and not risk_state.get("entries_allowed", False):
        return f"PAPER BUY BLOCKED {s.inst_id}: portfolio risk halt ({risk_state.get('halt_reason', 'risk state unavailable')})"

    if s.action == "BUY" and s.inst_id not in positions and cash > 0:
        fill = s.price * (1.0 + slippage)
        if not math.isfinite(fill) or fill <= 0 or not math.isfinite(s.atr) or s.atr <= 0:
            return f"PAPER BUY BLOCKED {s.inst_id}: invalid price or ATR; risk sizing unavailable"
        # Approximate equity conservatively from cash plus existing positions at entry cost.
        gross_exposure = sum(
            float(pos.get("quantity", 0.0)) * float(pos.get("entry_price", 0.0))
            for pos in positions.values()
        )
        equity = cash + gross_exposure + sum(float(pos.get("entry_fee", 0.0)) for pos in positions.values())
        risk_budget = equity * risk_pct / 100.0
        stop_distance = 2.0 * s.atr
        if not math.isfinite(stop_distance) or stop_distance <= 0 or stop_distance >= fill:
            return f"PAPER BUY BLOCKED {s.inst_id}: ATR stop distance is invalid or exceeds entry price"
        risk_limited_notional = risk_budget * fill / stop_distance
        position_cap = equity * min(allocation_pct, max_position_pct) / 100.0
        exposure_room = max(0.0, equity * max_gross_pct / 100.0 - gross_exposure)
        notional_budget = min(cash, position_cap, exposure_room, risk_limited_notional)
        qty = notional_budget / (fill * (1.0 + fee_rate)) if notional_budget > 0 else 0.0
        cost = qty * fill
        fee = cost * fee_rate
        if qty > 0 and cost + fee <= cash:
            ledger["cash_usdt"] = cash - cost - fee
            positions[s.inst_id] = {"quantity": qty, "entry_price": fill, "entry_fee": fee, "atr_at_entry": s.atr, "risk_budget_usdt": risk_budget, "stop_distance": stop_distance, "stop_price": fill - stop_distance, "opened_at": datetime.now(timezone.utc).isoformat()}
            return f"PAPER BUY {s.inst_id}: qty={qty:.8g}, fill={fill:.8g}, fee={fee:.6g}, risk_budget={risk_budget:.6g}, gross_cap={max_gross_pct:.3g}%"
        return f"PAPER BUY BLOCKED {s.inst_id}: risk or exposure limits leave no position budget"

    if s.action == "SELL" and s.inst_id in positions:
        pos = positions.pop(s.inst_id)
        fill = s.price * (1.0 - slippage)
        proceeds = float(pos["quantity"]) * fill
        fee = proceeds * fee_rate
        net = proceeds - fee
        invested = float(pos["quantity"]) * float(pos["entry_price"]) + float(pos.get("entry_fee", 0.0))
        pnl = net - invested
        ledger["cash_usdt"] = cash + net
        ledger["closed_trades"].append({"instId": s.inst_id, "closed_at": datetime.now(timezone.utc).isoformat(), "quantity": pos["quantity"], "entry_price": pos["entry_price"], "exit_price": fill, "pnl_usdt": pnl, "exit_fee": fee})
        return f"PAPER SELL {s.inst_id}: qty={pos['quantity']:.8g}, fill={fill:.8g}, realized PnL={pnl:.6g} USDT"
    return None

def save_ledger(path: Path, ledger: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix+".tmp")
    tmp.write_text(json.dumps(ledger, indent=2), encoding="utf-8")
    tmp.replace(path)

def send_telegram(message: str) -> bool:
    token, chat = os.getenv("TELEGRAM_BOT_TOKEN","").strip(), os.getenv("TELEGRAM_CHAT_ID","").strip()
    if not token or not chat:
        print("Telegram not configured; alert skipped.")
        return False
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    body = urllib.parse.urlencode({"chat_id":chat,"text":message}).encode()
    try:
        req = urllib.request.Request(url,data=body,method="POST")
        with urllib.request.urlopen(req,timeout=15) as response:
            return bool(json.loads(response.read().decode("utf-8")).get("ok"))
    except Exception as exc:
        print(f"Telegram delivery failed: {exc}")
        return False

def run_once() -> int:
    universe, ticker_snapshot = get_spot_market_snapshot()
    if not universe:
        print("No eligible USDT Spot markets; refusing to record a successful observation.")
        return 2
    batch_size = max(1,int(os.getenv("BATCH_SIZE","100")))
    state_path = Path("data/scan_state.json")
    try: state = json.loads(state_path.read_text()) if state_path.exists() else {}
    except (json.JSONDecodeError,OSError): state = {}
    offset = int(state.get("offset",0)) % len(universe)
    batch = [universe[(offset+i)%len(universe)] for i in range(min(batch_size,len(universe)))]
    if len(batch) < len(universe):
        print(
            f"Partial scan: BATCH_SIZE={len(batch)} is below eligible universe={len(universe)}; "
            "this run cannot count toward the 30-day full-universe observation gate."
        )
    next_offset = (offset + len(batch)) % len(universe)
    state_path.parent.mkdir(parents=True,exist_ok=True)
    ledger_path = Path(os.getenv("PAPER_LEDGER_PATH","data/paper_ledger.json"))
    ledger = load_ledger(ledger_path,float(os.getenv("PAPER_INITIAL_USDT","1000")))
    # Mark open positions outside the eligible scan universe from the same ticker
    # snapshot, avoiding a second network request and preserving fail-closed marks.
    mark_prices = {item["instId"]: item["last"] for item in universe}
    open_position_ids = set(ledger.get("positions", {})) if isinstance(ledger.get("positions", {}), dict) else set()
    missing_position_ids = open_position_ids - set(mark_prices)
    if missing_position_ids:
        mark_prices.update(get_position_mark_prices(missing_position_ids, ticker_snapshot))
    paper_fee_rate = float(os.getenv("PAPER_FEE_RATE", "0.001"))
    paper_slippage_rate = float(os.getenv("PAPER_SLIPPAGE_RATE", "0.0005"))
    if (not math.isfinite(paper_fee_rate) or not math.isfinite(paper_slippage_rate)
            or paper_fee_rate < 0 or paper_slippage_rate < 0
            or paper_fee_rate >= 1 or paper_slippage_rate >= 1):
        raise ValueError("paper fee and slippage rates must be finite values in [0, 1)")
    estimated_exit_cost_rate = 1.0 - (1.0 - paper_slippage_rate) * (1.0 - paper_fee_rate)
    risk_state = update_paper_risk_state(
        ledger, mark_prices,
        max_daily_loss_pct=float(os.getenv("PAPER_MAX_DAILY_LOSS_PCT", "2")),
        max_drawdown_pct=float(os.getenv("PAPER_MAX_DRAWDOWN_PCT", "10")),
        estimated_exit_cost_rate=estimated_exit_cost_rate,
    )
    equity = risk_state.get("last_equity")
    daily_pnl = risk_state.get("daily_pnl_pct")
    peak_drawdown = risk_state.get("peak_drawdown_pct")
    equity_text = f"{equity:.4f} USDT" if isinstance(equity, (int, float)) and math.isfinite(equity) else "unavailable"
    daily_text = f"{daily_pnl:.2f}%" if isinstance(daily_pnl, (int, float)) and math.isfinite(daily_pnl) else "unavailable"
    drawdown_text = f"{peak_drawdown:.2f}%" if isinstance(peak_drawdown, (int, float)) and math.isfinite(peak_drawdown) else "unavailable"
    print(
        f"Paper risk: equity={equity_text} | daily={daily_text} | "
        f"peak_DD={drawdown_text} | "
        f"new_entries_allowed={risk_state.get('entries_allowed', False)} | "
        f"reason={risk_state.get('halt_reason', 'risk state unavailable')}"
    )
    alerts = []
    completed_markets = 0
    failed_markets = 0
    signals_recorded = 0
    for market in batch:
        try:
            candles = fetch_candles(market["instId"])
            s = analyze(market["instId"], candles)
        except (MarketDataError,ValueError,IndexError) as exc:
            failed_markets += 1
            print(f"Skipped {market['instId']}: {exc}"); continue
        if s is None:
            failed_markets += 1
            print(f"Skipped {market['instId']}: insufficient or invalid completed candle history")
            continue
        candle_timestamp = candles[-1][0]
        max_candle_age = os.getenv("PAPER_MAX_CANDLE_AGE_MINUTES", "120")
        if not is_fresh_closed_candle(candle_timestamp, max_candle_age):
            failed_markets += 1
            print(f"Skipped {market['instId']}: completed 1H candle is stale or timestamp is invalid")
            continue
        if not is_new_closed_candle(market["instId"], candle_timestamp, ledger):
            print(f"Skipped {market['instId']}: completed candle already processed ({candle_timestamp})")
            continue
        completed_markets += 1
        signals_recorded += 1
        record_signal(s,ledger,int(float(candle_timestamp)))
        paper_result = apply_paper_trade(s, ledger)
        if paper_result: print(paper_result)
        if s.action in ("BUY","SELL","NO_TRADE"): alerts.append(s)
        print(f"{s.inst_id}: {s.action} | price={s.price:g} | RSI={s.rsi:.1f} | {s.reason}")
        time.sleep(0.12)
    ledger["last_scan"] = {
        "completed_at": datetime.now(timezone.utc).isoformat(),
        "universe_size": len(universe),
        "batch_size": len(batch),
        "completed_markets": completed_markets,
        "failed_markets": failed_markets,
        "signals_recorded": signals_recorded,
    }
    recorded_today = record_completed_session(
        ledger,
        universe_size=len(universe),
        expected_markets=len(universe),
        scanned_markets=completed_markets,
        failed_markets=failed_markets,
        signal_count=signals_recorded,
    )
    save_ledger(ledger_path,ledger)
    # Advance the scan cursor only after the ledger commit succeeds. If this
    # checkpoint fails, the batch is safely replayed and candle deduplication
    # prevents duplicate paper processing.
    state_tmp = state_path.with_suffix(state_path.suffix + ".tmp")
    state_tmp.write_text(json.dumps({"offset": next_offset}), encoding="utf-8")
    state_tmp.replace(state_path)
    session_gate = paper_session_gate(ledger)
    print(
        f"Paper sessions: {session_gate['completed_sessions']}/"
        f"{session_gate['required_sessions']} distinct UTC days "
        f"({session_gate['remaining_sessions']} remaining); "
        f"new_session_recorded={recorded_today}; "
        f"paper_gate_ready={session_gate['ready']}"
    )
    if alerts:
        lines = ["OKX SPOT SIGNALS — 1H (PAPER ONLY)"]
        lines += [f"{s.action} {s.inst_id} | ref={s.price:g} | RSI={s.rsi:.1f} | ATR={s.atr:.6g}\n{s.reason}" for s in alerts[:20]]
        send_telegram("\n".join(lines))
    print(f"Universe={len(universe)} | scanned={len(batch)} | alerts={len(alerts)}")
    return 0

def main() -> int:
    load_dotenv()
    parser = argparse.ArgumentParser(description="OKX Spot signal-only / paper journal")
    parser.add_argument("--once", action="store_true", help="run one scan cycle (default)")
    parser.parse_args()
    return run_once()

if __name__ == "__main__":
    raise SystemExit(main())
