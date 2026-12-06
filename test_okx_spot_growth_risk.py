import os
import unittest
from unittest.mock import patch
from agent import Signal, apply_paper_trade
from paper_risk import update_paper_risk_state
from datetime import datetime, timezone

class OkxSpotGrowthRiskTests(unittest.TestCase):
    def test_buys_remain_disabled_by_default(self):
        with patch.dict(os.environ, {}, clear=True):
            ledger = {"cash_usdt": 1000.0, "positions": {}, "closed_trades": []}
            result = apply_paper_trade(Signal("BTC-USDT", "BUY", 100.0, 60.0, 110.0, 100.0, 1.0, 5.0, "test"), ledger)
            self.assertIn("PAPER_ALLOW_BUYS is disabled", result)
            self.assertEqual(ledger["positions"], {})

    def test_maximum_open_positions_blocks_new_paper_entry(self):
        ledger = {"cash_usdt": 800.0, "positions": {"BTC-USDT": {"quantity": 1, "entry_price": 100, "atr_at_entry": 5}, "ETH-USDT": {"quantity": 1, "entry_price": 100, "atr_at_entry": 5}}, "closed_trades": []}
        env = {"PAPER_ALLOW_BUYS": "true", "PAPER_MAX_OPEN_POSITIONS": "2"}
        with patch.dict(os.environ, env, clear=True):
            result = apply_paper_trade(Signal("SOL-USDT", "BUY", 100.0, 60.0, 110.0, 100.0, 1.0, 5.0, "test"), ledger)
        self.assertIn("maximum open positions reached (2)", result)
        self.assertNotIn("SOL-USDT", ledger["positions"])

    def test_default_risk_budget_is_quarter_percent(self):
        ledger = {"cash_usdt": 1000.0, "positions": {}, "closed_trades": []}
        with patch.dict(os.environ, {"PAPER_ALLOW_BUYS": "true"}, clear=True):
            result = apply_paper_trade(Signal("BTC-USDT", "BUY", 100.0, 60.0, 110.0, 100.0, 1.0, 5.0, "test"), ledger)
        self.assertIn("PAPER BUY BTC-USDT", result)
        self.assertAlmostEqual(ledger["positions"]["BTC-USDT"]["risk_budget_usdt"], 2.5, places=6)

    def test_default_daily_loss_limit_is_one_percent(self):
        ledger = {"cash_usdt": 1000.0, "positions": {}, "risk_state": {"utc_date": "2026-12-07", "day_start_equity": 1000.0, "peak_equity": 1000.0}}
        ledger["cash_usdt"] = 990.0
        state = update_paper_risk_state(ledger, {}, now=datetime(2026,12,7,tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertEqual(state["halt_reason"], "MAX_DAILY_LOSS")

    def test_default_drawdown_limit_is_five_percent(self):
        ledger = {"cash_usdt": 950.0, "positions": {}, "risk_state": {"utc_date": "2026-12-07", "day_start_equity": 1000.0, "peak_equity": 1000.0}}
        state = update_paper_risk_state(ledger, {}, now=datetime(2026,12,7,tzinfo=timezone.utc))
        self.assertTrue(state["drawdown_halt"])
        self.assertEqual(state["halt_reason"], "MAX_PEAK_DRAWDOWN")

if __name__ == "__main__":
    unittest.main()
