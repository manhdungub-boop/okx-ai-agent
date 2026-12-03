import unittest
from datetime import datetime, timezone, timedelta
from paper_risk import update_paper_risk_state


class PaperRiskTests(unittest.TestCase):
    def test_daily_loss_halts_new_entries(self):
        ledger = {"cash_usdt": 800.0, "positions": {"BTC-USDT": {"quantity": 2.0}}}
        update_paper_risk_state(ledger, {"BTC-USDT": 100.0}, max_daily_loss_pct=2,
                                max_drawdown_pct=20, now=datetime(2026, 12, 3, 8, tzinfo=timezone.utc))
        state = update_paper_risk_state(ledger, {"BTC-USDT": 90.0}, max_daily_loss_pct=2,
                                        max_drawdown_pct=20, now=datetime(2026, 12, 3, 12, tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertTrue(state["daily_loss_halt"])
        self.assertEqual(state["halt_reason"], "MAX_DAILY_LOSS")

    def test_peak_drawdown_halt_persists_across_utc_days(self):
        ledger = {"cash_usdt": 1000.0, "positions": {}}
        update_paper_risk_state(ledger, {}, max_daily_loss_pct=50, max_drawdown_pct=10,
                                now=datetime(2026, 12, 3, 12, tzinfo=timezone.utc))
        ledger["cash_usdt"] = 890.0
        state = update_paper_risk_state(ledger, {}, max_daily_loss_pct=50, max_drawdown_pct=10,
                                        now=datetime(2026, 12, 4, 12, tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertTrue(state["drawdown_halt"])
        self.assertEqual(state["halt_reason"], "MAX_PEAK_DRAWDOWN")

    def test_missing_position_mark_fails_closed(self):
        ledger = {"cash_usdt": 900.0, "positions": {"ETH-USDT": {"quantity": 1.0}}}
        state = update_paper_risk_state(ledger, {}, now=datetime(2026, 12, 3, tzinfo=timezone.utc))
        self.assertFalse(state["entries_allowed"])
        self.assertEqual(state["missing_marks"], ["ETH-USDT"])

    def test_nan_and_infinite_marks_fail_closed(self):
        for bad_mark in (float("nan"), float("inf"), float("-inf"), 0.0, -1.0):
            with self.subTest(mark=bad_mark):
                ledger = {"cash_usdt": 900.0, "positions": {"ETH-USDT": {"quantity": 1.0}}}
                state = update_paper_risk_state(
                    ledger, {"ETH-USDT": bad_mark},
                    now=datetime(2026, 12, 3, tzinfo=timezone.utc))
                self.assertFalse(state["entries_allowed"])
                self.assertEqual(state["halt_reason"], "MISSING_POSITION_MARK")
                self.assertEqual(state["missing_marks"], ["ETH-USDT"])

    def test_invalid_position_quantity_fails_closed(self):
        for quantity in (float("nan"), float("inf"), 0.0, -1.0, True, "not-a-number"):
            with self.subTest(quantity=quantity):
                ledger = {"cash_usdt": 900.0, "positions": {"ETH-USDT": {"quantity": quantity}}}
                state = update_paper_risk_state(
                    ledger, {"ETH-USDT": 100.0},
                    now=datetime(2026, 12, 3, tzinfo=timezone.utc))
                self.assertFalse(state["entries_allowed"])
                self.assertEqual(state["halt_reason"], "INVALID_LEDGER")

    def test_invalid_cash_fails_closed(self):
        for cash in (float("nan"), float("inf"), -1.0, True, "bad"):
            with self.subTest(cash=cash):
                state = update_paper_risk_state(
                    {"cash_usdt": cash, "positions": {}}, {},
                    now=datetime(2026, 12, 3, tzinfo=timezone.utc))
                self.assertFalse(state["entries_allowed"])
                self.assertEqual(state["halt_reason"], "INVALID_LEDGER")

    def test_invalid_risk_limits_fail_closed(self):
        for limit in (float("nan"), float("inf"), 0.0, -1.0, 101.0):
            with self.subTest(limit=limit):
                state = update_paper_risk_state(
                    {"cash_usdt": 1000.0, "positions": {}}, {},
                    max_daily_loss_pct=limit,
                    now=datetime(2026, 12, 3, tzinfo=timezone.utc))
                self.assertFalse(state["entries_allowed"])
                self.assertEqual(state["halt_reason"], "INVALID_RISK_LIMIT")

    def test_daily_anchor_resets_at_utc_date_boundary(self):
        ledger = {"cash_usdt": 1000.0, "positions": {}}
        update_paper_risk_state(ledger, {}, now=datetime(2026, 12, 3, 12, tzinfo=timezone.utc))
        ledger["cash_usdt"] = 990.0
        state = update_paper_risk_state(
            ledger, {}, now=datetime(2026, 12, 4, 8, tzinfo=timezone(timedelta(hours=7))))
        self.assertEqual(state["utc_date"], "2026-12-04")
        self.assertAlmostEqual(state["day_start_equity"], 990.0)
        self.assertAlmostEqual(state["peak_equity"], 1000.0)

    def test_naive_timestamp_rejected(self):
        with self.assertRaises(ValueError):
            update_paper_risk_state({}, {}, now=datetime(2026, 12, 3))

    def test_timezone_with_undefined_offset_rejected(self):
        class InvalidTimezone(timedelta.__class__):
            pass
        class NoOffset(datetime.tzinfo if hasattr(datetime, "tzinfo") else object):
            pass
        # A tzinfo object whose utcoffset is undefined is not a valid aware timestamp.
        from datetime import tzinfo
        class UndefinedOffset(tzinfo):
            def utcoffset(self, dt):
                return None
        with self.assertRaises(ValueError):
            update_paper_risk_state({}, {}, now=datetime(2026, 12, 3, tzinfo=UndefinedOffset()))


if __name__ == "__main__":
    unittest.main()
