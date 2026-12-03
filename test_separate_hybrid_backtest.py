import unittest
from unittest.mock import patch

from hybrid_backtest import run_backtest


def candles(count=220):
    return [
        {"open": 100.0, "high": 100.2, "low": 99.8, "close": 100.0, "volume": 1000.0}
        for _ in range(count)
    ]


def short_signal(_candles, _equity):
    return {
        "side": "SHORT",
        "strategy": "FUTURES_SHORT",
        "risk": {"stop_distance": 2.0},
    }


class SideScopedBacktestTests(unittest.TestCase):
    @patch("hybrid_backtest.evaluate_hybrid_signal", side_effect=short_signal)
    def test_spot_scope_excludes_every_short_signal(self, _mock):
        result = run_backtest(candles(), allowed_sides={"LONG"})
        self.assertEqual(result["trade_count"], 0)
        self.assertEqual(result["allowed_sides"], ["LONG"])

    @patch("hybrid_backtest.evaluate_hybrid_signal", side_effect=short_signal)
    def test_futures_scope_keeps_short_signals(self, _mock):
        result = run_backtest(candles(), allowed_sides={"SHORT"}, max_hold_bars=2)
        self.assertEqual(result["trade_count"], 1)
        self.assertEqual(result["trades"][0]["side"], "SHORT")

    def test_empty_or_unknown_side_scope_rejected(self):
        with self.assertRaises(ValueError):
            run_backtest(candles(), allowed_sides=set())
        with self.assertRaises(ValueError):
            run_backtest(candles(), allowed_sides={"BUY"})

    def test_default_scope_preserves_hybrid_behavior(self):
        result = run_backtest(candles())
        self.assertEqual(result["allowed_sides"], ["LONG", "SHORT"])
        self.assertFalse(result["execution_enabled"])


if __name__ == "__main__":
    unittest.main()
