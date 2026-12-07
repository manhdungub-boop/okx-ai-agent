import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from io import BytesIO
from agent import analyze, ema, rsi, is_new_closed_candle

def candle(close):
    return ["0", "0", str(close * 1.01), str(close * 0.99), str(close), "0", "0", "0", "1"]

class PublicMarketDataTests(unittest.TestCase):
    def _response(self, body):
        class Response(BytesIO):
            def __enter__(self):
                return self
            def __exit__(self, *args):
                self.close()
        return Response(body if isinstance(body, bytes) else body.encode("utf-8"))

    def test_get_position_mark_prices_uses_existing_snapshot_and_filters_invalid_rows(self):
        from agent import get_position_mark_prices
        ticker_by_id = {
            "CT-USDT": {"instId": "CT-USDT", "last": "0.025"},
            "CP-USDT": {"instId": "CP-USDT", "last": "0.0"},
            "FOGO-USDT": {"instId": "FOGO-USDT", "last": "not-a-number"},
            "BOOL-USDT": {"instId": "BOOL-USDT", "last": True},
        }
        with patch("agent.okx_get") as get:
            marks = get_position_mark_prices(
                {"CT-USDT", "CP-USDT", "FOGO-USDT", "BOOL-USDT", "MISSING-USDT"},
                ticker_by_id,
            )
        get.assert_not_called()
        self.assertEqual(marks, {"CT-USDT": 0.025})

    def test_get_position_mark_prices_handles_empty_positions_without_network(self):
        from agent import get_position_mark_prices
        with patch("agent.okx_get") as get:
            self.assertEqual(get_position_mark_prices(set(), {}), {})
        get.assert_not_called()

    def test_okx_public_get_accepts_valid_data_rows(self):
        from agent import okx_get
        body = '{"code":"0","msg":"","data":[{"instId":"BTC-USDT"}]}'
        with patch("agent.urllib.request.urlopen", return_value=self._response(body)):
            self.assertEqual(okx_get("/api/v5/market/tickers", {"instType":"SPOT"}), [{"instId":"BTC-USDT"}])

    def test_okx_public_get_rejects_exchange_error(self):
        from agent import okx_get, MarketDataError
        body = '{"code":"50011","msg":"rate limit","data":[]}'
        with patch("agent.urllib.request.urlopen", return_value=self._response(body)):
            with self.assertRaisesRegex(MarketDataError, "code=50011"):
                okx_get("/api/v5/market/tickers", {"instType":"SPOT"})

    def test_okx_public_get_rejects_non_object_json(self):
        from agent import okx_get, MarketDataError
        with patch("agent.urllib.request.urlopen", return_value=self._response('[]')):
            with self.assertRaisesRegex(MarketDataError, "top-level JSON"):
                okx_get("/api/v5/market/tickers")

    def test_okx_public_get_accepts_candle_array_rows(self):
        from agent import okx_get
        body = '{"code":"0","msg":"","data":[["1700000000000","1","2","0.5","1.5","10","15","0","1"]]}'
        with patch("agent.urllib.request.urlopen", return_value=self._response(body)):
            rows = okx_get("/api/v5/market/candles", {"instId":"BTC-USDT"})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][4], "1.5")

    def test_okx_public_get_rejects_malformed_data_rows(self):
        from agent import okx_get, MarketDataError
        with patch("agent.urllib.request.urlopen", return_value=self._response('{"code":"0","data":[null]}')):
            with self.assertRaisesRegex(MarketDataError, "list of non-empty objects or rows"):
                okx_get("/api/v5/market/tickers")

    def test_okx_public_get_rejects_invalid_json(self):
        from agent import okx_get, MarketDataError
        with patch("agent.urllib.request.urlopen", return_value=self._response("{bad json")):
            with self.assertRaises(MarketDataError):
                okx_get("/api/v5/market/tickers")


class IndicatorTests(unittest.TestCase):
    def test_ema_insufficient_history(self):
        self.assertEqual(ema([1.0, 2.0], 3), [])
    def test_ema_seed_average(self):
        self.assertAlmostEqual(ema([1.0, 2.0, 3.0], 3)[0], 2.0)
    def test_rsi_flat_series_neutral(self):
        self.assertEqual(rsi([100.0] * 20), 50.0)
    def test_rsi_rising_series(self):
        self.assertEqual(rsi([float(i) for i in range(20)]), 100.0)
    def test_analyze_history_guard(self):
        self.assertIsNone(analyze("BTC-USDT", [candle(100.0)] * 30))

    def test_run_once_missing_position_mark_fails_closed_without_crashing(self):
        from agent import Signal, run_once
        from tempfile import TemporaryDirectory
        from pathlib import Path

        ledger = {
            "cash_usdt": 729.0,
            "positions": {"CT-USDT": {"quantity": 1.0, "entry_price": 1.0}},
            "signals": [],
            "closed_trades": [],
            "risk_state": None,
        }
        signal = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        with TemporaryDirectory() as directory:
            previous_directory = os.getcwd()
            try:
                os.chdir(directory)
                isolated_ledger_path = Path(directory) / "isolated" / "paper_ledger.json"
                with (
                    patch("agent.get_spot_market_snapshot", return_value=(
                        [{"instId": "BTC-USDT", "last": 100.0, "quote_volume": 5000000.0}],
                        {},
                    )),
                    patch("agent.load_ledger", return_value=ledger),
                    patch("agent.fetch_candles", return_value=[
                        ["1796571000000", "100", "101", "99", "100", "1", "1", "1", "1"]
                    ]),
                    patch("agent.analyze", return_value=signal),
                    patch("agent.is_fresh_closed_candle", return_value=True),
                    patch("agent.is_new_closed_candle", return_value=True),
                    patch("agent.time.sleep"),
                    patch("agent.send_telegram"),
                    patch.dict(os.environ, {
                        "PAPER_ALLOW_BUYS": "true",
                        "PAPER_LEDGER_PATH": str(isolated_ledger_path),
                    }),
                ):
                    self.assertEqual(run_once(), 0)
                self.assertNotIn("BTC-USDT", ledger["positions"])
                self.assertFalse(ledger["risk_state"]["entries_allowed"])
                self.assertEqual(ledger["risk_state"]["halt_reason"], "MISSING_POSITION_MARK")
                self.assertEqual(ledger["risk_state"]["missing_marks"], ["CT-USDT"])
                self.assertTrue(isolated_ledger_path.exists())
                self.assertEqual(json.loads(isolated_ledger_path.read_text(encoding="utf-8")), ledger)
            finally:
                os.chdir(previous_directory)

    def test_run_once_fails_closed_when_public_universe_is_empty(self):
        from agent import run_once
        with TemporaryDirectory() as directory:
            previous_directory = os.getcwd()
            try:
                os.chdir(directory)
                with patch("agent.get_spot_market_snapshot", return_value=([], {})):
                    self.assertEqual(run_once(), 2)
                self.assertFalse(Path("data/paper_ledger.json").exists())
            finally:
                os.chdir(previous_directory)

    def test_scan_does_not_count_market_with_unusable_candle_history(self):
        from agent import run_once
        with TemporaryDirectory() as directory:
            previous_directory = os.getcwd()
            try:
                os.chdir(directory)
                with patch("agent.get_spot_market_snapshot", return_value=(
                    [{"instId": "BTC-USDT", "last": 60000.0, "quote_volume": 5000000.0}],
                    {"BTC-USDT": {"instId": "BTC-USDT", "last": "60000"}},
                )), patch("agent.fetch_candles", return_value=[]), patch("agent.time.sleep"), patch("agent.send_telegram"):
                    self.assertEqual(run_once(), 0)
                ledger = json.loads(Path("data/paper_ledger.json").read_text(encoding="utf-8"))
                self.assertEqual(ledger.get("paper_sessions", []), [])
            finally:
                os.chdir(previous_directory)

    def test_run_once_persists_risk_and_scan_observation_metadata(self):
        from agent import Signal, run_once

        signal = Signal("BTC-USDT", "NO_TRADE", 100.0, 50.0, 101.0, 99.0, 0.0, 2.0, "test")
        with TemporaryDirectory() as directory:
            previous_directory = os.getcwd()
            try:
                os.chdir(directory)
                with (
                    patch("agent.get_spot_market_snapshot", return_value=(
                        [{"instId": "BTC-USDT", "last": 100.0, "quote_volume": 5000000.0}],
                        {"BTC-USDT": {"instId": "BTC-USDT", "last": "100"}},
                    )),
                    patch("agent.fetch_candles", return_value=[
                        ["1796571000000", "100", "101", "99", "100", "1", "1", "1", "1"]
                    ]),
                    patch("agent.analyze", return_value=signal),
                    patch("agent.is_fresh_closed_candle", return_value=True),
                    patch("agent.is_new_closed_candle", return_value=True),
                    patch("agent.time.sleep"),
                    patch("agent.send_telegram"),
                    patch.dict(os.environ, {
                        "PAPER_ALLOW_BUYS": "false",
                        "PAPER_LEDGER_PATH": "data/paper_ledger.json",
                        "BATCH_SIZE": "5",
                    }),
                ):
                    self.assertEqual(run_once(), 0)
                ledger = json.loads(Path("data/paper_ledger.json").read_text(encoding="utf-8"))
                self.assertIsInstance(ledger.get("risk_state"), dict)
                self.assertTrue(ledger["risk_state"].get("last_marked_at"))
                scan = ledger.get("last_scan", {})
                self.assertEqual(scan.get("universe_size"), 1)
                self.assertEqual(scan.get("completed_markets"), 1)
                self.assertEqual(scan.get("failed_markets"), 0)
                self.assertEqual(scan.get("signals_recorded"), 1)
            finally:
                os.chdir(previous_directory)

    def test_paper_buy_and_sell_are_virtual_only(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}):
            result = apply_paper_trade(buy, ledger)
        self.assertTrue(result.startswith("PAPER BUY"))
        self.assertIn("BTC-USDT", ledger["positions"])
        cash_after_buy = ledger["cash_usdt"]
        sell = Signal("BTC-USDT", "SELL", 110.0, 40.0, 98.0, 99.0, -0.2, 2.0, "test")
        result = apply_paper_trade(sell, ledger)
        self.assertTrue(result.startswith("PAPER SELL"))
        self.assertNotIn("BTC-USDT", ledger["positions"])
        self.assertGreater(ledger["cash_usdt"], cash_after_buy)
        self.assertEqual(len(ledger["closed_trades"]), 1)

    def test_paper_position_is_capped_by_atr_risk_and_position_limit(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 20.0, "test")
        with patch.dict(os.environ, {
            "PAPER_ALLOW_BUYS": "true",
            "PAPER_RISK_PER_TRADE_PCT": "0.5",
            "PAPER_ALLOCATION_PCT": "10",
            "PAPER_MAX_POSITION_PCT": "10",
            "PAPER_MAX_GROSS_EXPOSURE_PCT": "30",
        }):
            result = apply_paper_trade(buy, ledger)
        self.assertTrue(result.startswith("PAPER BUY"))
        position = ledger["positions"]["BTC-USDT"]
        notional = position["quantity"] * position["entry_price"]
        self.assertLessEqual(notional, 12.5 + 1e-6)
        self.assertAlmostEqual(position["risk_budget_usdt"], 5.0)
        self.assertAlmostEqual(position["stop_distance"], 40.0)

    def test_paper_position_respects_gross_exposure_cap(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        with patch.dict(os.environ, {
            "PAPER_ALLOW_BUYS": "true",
            "PAPER_RISK_PER_TRADE_PCT": "2",
            "PAPER_ALLOCATION_PCT": "10",
            "PAPER_MAX_POSITION_PCT": "10",
            "PAPER_MAX_GROSS_EXPOSURE_PCT": "15",
        }):
            for symbol in ("BTC-USDT", "ETH-USDT", "SOL-USDT"):
                signal = Signal(symbol, "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 1.0, "test")
                apply_paper_trade(signal, ledger)
        gross = sum(p["quantity"] * p["entry_price"] for p in ledger["positions"].values())
        self.assertLessEqual(gross, 150.0 + 1e-6)

    def test_paper_atr_stop_closes_position_without_sell_signal(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}):
            opened = apply_paper_trade(buy, ledger)
        self.assertTrue(opened.startswith("PAPER BUY"))
        position = ledger["positions"]["BTC-USDT"]
        self.assertAlmostEqual(position["stop_price"], position["entry_price"] - 4.0)
        cash_after_buy = ledger["cash_usdt"]
        # Stop management must run even while opening new paper buys is disabled.
        buy_signal_below_stop = Signal("BTC-USDT", "BUY", 90.0, 55.0, 99.0, 98.0, 0.1, 2.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "false"}):
            closed = apply_paper_trade(buy_signal_below_stop, ledger)
        self.assertTrue(closed.startswith("PAPER ATR STOP"))
        self.assertNotIn("BTC-USDT", ledger["positions"])
        self.assertGreater(ledger["cash_usdt"], cash_after_buy)
        self.assertEqual(ledger["closed_trades"][-1]["exit_reason"], "ATR_INITIAL_STOP")
        self.assertLess(ledger["closed_trades"][-1]["exit_price"], position["stop_price"])

    def test_atr_trailing_stop_never_loosens(self):
        from agent import update_atr_trailing_stop
        position = {"entry_price": 100.0, "atr_at_entry": 2.0, "stop_price": 108.0}
        self.assertFalse(update_atr_trailing_stop(position, 110.0, 10.0))
        self.assertEqual(position["stop_price"], 108.0)

    def test_atr_trailing_stop_waits_for_one_entry_atr_favorable_move(self):
        from agent import update_atr_trailing_stop
        position = {"entry_price": 100.0, "atr_at_entry": 2.0, "stop_price": 96.0}
        self.assertFalse(update_atr_trailing_stop(position, 101.99, 1.0))
        self.assertEqual(position["stop_price"], 96.0)
        self.assertTrue(update_atr_trailing_stop(position, 103.0, 1.0))
        self.assertAlmostEqual(position["stop_price"], 100.5)

    def test_trailing_stop_raised_on_close_only_triggers_next_candle(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}):
            self.assertTrue(apply_paper_trade(buy, ledger).startswith("PAPER BUY"))
        position = ledger["positions"]["BTC-USDT"]
        favorable_close = Signal("BTC-USDT", "HOLD", 103.0, 60.0, 102.0, 99.0, 0.3, 1.0, "test")
        self.assertIsNone(apply_paper_trade(favorable_close, ledger))
        self.assertIn("BTC-USDT", ledger["positions"])
        self.assertAlmostEqual(position["stop_price"], 100.5)
        next_candle = Signal("BTC-USDT", "HOLD", 100.0, 50.0, 101.0, 99.0, 0.0, 1.0, "test")
        self.assertTrue(apply_paper_trade(next_candle, ledger).startswith("PAPER ATR STOP"))
        self.assertEqual(ledger["closed_trades"][-1]["exit_reason"], "ATR_INITIAL_STOP")

    def test_trailing_stop_invalid_atr_does_not_mutate_position(self):
        from agent import update_atr_trailing_stop
        position = {"entry_price": 100.0, "atr_at_entry": 2.0, "stop_price": 96.0}
        before = dict(position)
        self.assertFalse(update_atr_trailing_stop(position, 110.0, float("nan")))
        self.assertEqual(position, before)
        self.assertFalse(update_atr_trailing_stop(position, 110.0, 0.0))
        self.assertEqual(position, before)

    def test_legacy_position_without_atr_metadata_is_unchanged(self):
        from agent import update_atr_trailing_stop
        position = {"entry_price": 100.0, "stop_price": 95.0, "quantity": 1.0}
        before = dict(position)
        self.assertFalse(update_atr_trailing_stop(position, 120.0, 1.0))
        self.assertEqual(position, before)

    def test_gap_through_initial_stop_exits_at_worse_observed_price(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}):
            apply_paper_trade(buy, ledger)
        stop = ledger["positions"]["BTC-USDT"]["stop_price"]
        gap = Signal("BTC-USDT", "HOLD", 80.0, 40.0, 95.0, 98.0, -0.2, 2.0, "gap")
        apply_paper_trade(gap, ledger)
        self.assertLess(ledger["closed_trades"][-1]["exit_price"], stop)

    def test_paper_buy_rejects_stop_distance_at_or_above_entry(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 60.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}):
            result = apply_paper_trade(buy, ledger)
        self.assertIn("ATR stop distance is invalid", result)
        self.assertEqual(ledger["positions"], {})
        self.assertEqual(ledger["cash_usdt"], 1000.0)

    def test_paper_buy_fails_closed_when_atr_is_invalid(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 0.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}):
            result = apply_paper_trade(buy, ledger)
        self.assertIn("invalid price or ATR", result)
        self.assertEqual(ledger["cash_usdt"], 1000.0)
        self.assertEqual(ledger["positions"], {})

    def test_new_paper_buys_are_blocked_by_default(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "false"}):
            result = apply_paper_trade(buy, ledger)
        self.assertIn("PAPER BUY BLOCKED", result)
        self.assertEqual(ledger["cash_usdt"], 1000.0)
        self.assertEqual(ledger["positions"], {})

    def test_paper_ledger_round_trip_preserves_positions_and_pnl(self):
        from agent import load_ledger, save_ledger
        with TemporaryDirectory() as directory:
            path = Path(directory) / "data" / "paper_ledger.json"
            original = {
                "cash_usdt": 875.25,
                "initial_balance_usdt": 1000.0,
                "positions": {"BTC-USDT": {"quantity": 0.002, "entry_price": 50000.0, "entry_fee": 0.1}},
                "signals": [{"instId": "BTC-USDT", "action": "BUY"}],
                "closed_trades": [{"instId": "ETH-USDT", "pnl_usdt": 12.5}],
            }
            save_ledger(path, original)
            restored = load_ledger(path, 1000.0)
            self.assertEqual(restored, original)

    def test_corrupt_paper_ledger_fails_closed(self):
        from agent import load_ledger
        with TemporaryDirectory() as directory:
            path = Path(directory) / "paper_ledger.json"
            path.write_text("{broken", encoding="utf-8")
            with self.assertRaises(RuntimeError):
                load_ledger(path, 1000.0)

    def test_universe_rejects_stock_category(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"XNVDA","instCategory":"3","instId":"XNVDA-USDT"}
        ticker = {"last":"100","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_rejects_stablecoin_base(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"USDC","instCategory":"1","instId":"USDC-USDT"}
        ticker = {"last":"1","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_rejects_rlusd_stablecoin_base(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"RLUSD","instCategory":"1","instId":"RLUSD-USDT"}
        ticker = {"last":"1","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_accepts_crypto_category_with_volume(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"BTC","instCategory":"1","instId":"BTC-USDT"}
        ticker = {"last":"60000","volCcy24h":"5000000"}
        self.assertTrue(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_rejects_boolean_market_price_and_volume(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"BTC","instCategory":"1","instId":"BTC-USDT"}
        valid_volume = {"volCcy24h":"5000000"}
        for bad_price in (True, False):
            with self.subTest(last=bad_price):
                self.assertFalse(is_eligible_crypto_spot(item, {**valid_volume, "last": bad_price}, 1000000))
        valid_price = {"last":"60000"}
        for bad_volume in (True, False):
            with self.subTest(volume=bad_volume):
                self.assertFalse(is_eligible_crypto_spot(item, {**valid_price, "volCcy24h": bad_volume}, 1000000))

    def test_universe_rejects_unknown_category(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"BTC","instCategory":"","instId":"BTC-USDT"}
        ticker = {"last":"60000","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

    def test_completed_candle_is_processed_only_once(self):
        ledger = {}
        self.assertTrue(is_new_closed_candle("BTC-USDT", "1796300000000", ledger))
        self.assertFalse(is_new_closed_candle("BTC-USDT", "1796300000000", ledger))
        self.assertFalse(is_new_closed_candle("BTC-USDT", "1796296400000", ledger))
        self.assertEqual(ledger["last_processed_candles"]["BTC-USDT"], 1796300000000)

    def test_new_completed_candle_advances_per_instrument(self):
        ledger = {}
        self.assertTrue(is_new_closed_candle("BTC-USDT", 1796300000000, ledger))
        self.assertTrue(is_new_closed_candle("ETH-USDT", 1796300000000, ledger))
        self.assertTrue(is_new_closed_candle("BTC-USDT", 1796303600000, ledger))
        self.assertEqual(ledger["last_processed_candles"]["BTC-USDT"], 1796303600000)

    def test_fresh_closed_candle_accepts_recent_one_hour_bar(self):
        from agent import is_fresh_closed_candle
        candle_open = 1_800_000_000_000
        now = candle_open + 60 * 60 * 1000 + 30 * 60 * 1000
        self.assertTrue(is_fresh_closed_candle(candle_open, 120, now))

    def test_fresh_closed_candle_rejects_stale_bar(self):
        from agent import is_fresh_closed_candle
        candle_open = 1_800_000_000_000
        now = candle_open + 60 * 60 * 1000 + 121 * 60 * 1000
        self.assertFalse(is_fresh_closed_candle(candle_open, 120, now))

    def test_fresh_closed_candle_rejects_future_or_invalid_values(self):
        from agent import is_fresh_closed_candle
        now = 1_800_000_000_000
        self.assertFalse(is_fresh_closed_candle(now, 120, now))
        self.assertFalse(is_fresh_closed_candle("bad", 120, now))
        self.assertFalse(is_fresh_closed_candle(now - 3_600_000, float("nan"), now))
        self.assertFalse(is_fresh_closed_candle(now - 3_600_000, 0, now))

    def test_completed_candle_rejects_invalid_timestamp(self):
        ledger = {}
        for value in ("bad", 0, -1, 1.5, float("nan"), float("inf")):
            with self.subTest(value=value):
                with self.assertRaisesRegex(ValueError, "finite integer"):
                    is_new_closed_candle("BTC-USDT", value, ledger)

if __name__ == "__main__":
    unittest.main()
