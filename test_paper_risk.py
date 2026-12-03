import unittest
from datetime import datetime, timezone, timedelta
from paper_risk import update_paper_risk_state

class PaperRiskTests(unittest.TestCase):
    def test_daily_loss_halts_new_entries(self):
        ledger={"cash_usdt":800.0,"positions":{"BTC-USDT":{"quantity":2.0}}}
        update_paper_risk_state(ledger,{"BTC-USDT":100.0},max_daily_loss_pct=2,max_drawdown_pct=20,now=datetime(2026,12,3,8,tzinfo=timezone.utc))
        state=update_paper_risk_state(ledger,{"BTC-USDT":90.0},max_daily_loss_pct=2,max_drawdown_pct=20,now=datetime(2026,12,3,12,tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertTrue(state["daily_loss_halt"])
        self.assertEqual(state["halt_reason"],"MAX_DAILY_LOSS")

    def test_peak_drawdown_halt_persists_across_utc_days(self):
        ledger={"cash_usdt":1000.0,"positions":{}}
        update_paper_risk_state(ledger,{},max_daily_loss_pct=50,max_drawdown_pct=10,now=datetime(2026,12,3,12,tzinfo=timezone.utc))
        ledger["cash_usdt"]=890.0
        state=update_paper_risk_state(ledger,{},max_daily_loss_pct=50,max_drawdown_pct=10,now=datetime(2026,12,4,12,tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertTrue(state["drawdown_halt"])
        self.assertEqual(state["halt_reason"],"MAX_PEAK_DRAWDOWN")

    def test_missing_position_mark_fails_closed(self):
        ledger={"cash_usdt":900.0,"positions":{"ETH-USDT":{"quantity":1.0}}}
        state=update_paper_risk_state(ledger,{},now=datetime(2026,12,3,tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertEqual(state["missing_marks"],["ETH-USDT"])

    def test_daily_anchor_resets_at_utc_date_boundary(self):
        ledger={"cash_usdt":1000.0,"positions":{}}
        update_paper_risk_state(ledger,{},now=datetime(2026,12,3,12,tzinfo=timezone.utc))
        ledger["cash_usdt"]=990.0
        state=update_paper_risk_state(ledger,{},now=datetime(2026,12,4,8,tzinfo=timezone(timedelta(hours=7))))
        self.assertEqual(state["utc_date"],"2026-12-04")
        self.assertAlmostEqual(state["day_start_equity"],990.0)
        self.assertAlmostEqual(state["peak_equity"],1000.0)

    def test_naive_timestamp_rejected(self):
        with self.assertRaises(ValueError):
            update_paper_risk_state({}, {}, now=datetime(2026,12,3))

if __name__=="__main__":
    unittest.main()
