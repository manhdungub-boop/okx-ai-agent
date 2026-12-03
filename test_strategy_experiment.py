import unittest

from strategies.time_series_momentum import time_series_momentum_signal
from strategy_experiment import evaluate_candidate


def candle(close):
    return ["0", str(close), str(close * 1.01), str(close * 0.99),
            str(close), "0", "0", "0", "1"]


class TimeSeriesMomentumTests(unittest.TestCase):
    def test_insufficient_history_returns_none(self):
        self.assertIsNone(time_series_momentum_signal("BTC-USDT", [candle(100.0)] * 59))

    def test_positive_trend_generates_buy(self):
        candles = [candle(float(100 + i)) for i in range(60)]
        signal = time_series_momentum_signal("BTC-USDT", candles)
        self.assertEqual(signal.action, "BUY")

    def test_negative_trend_generates_sell(self):
        candles = [candle(float(200 - i)) for i in range(60)]
        signal = time_series_momentum_signal("BTC-USDT", candles)
        self.assertEqual(signal.action, "SELL")

    def test_flat_series_does_not_generate_buy(self):
        signal = time_series_momentum_signal("BTC-USDT", [candle(100.0)] * 60)
        self.assertEqual(signal.action, "HOLD")

    def test_evaluation_keeps_execution_disabled_and_reports_three_windows(self):
        candles = [candle(100.0 + i * 0.01) for i in range(2220)]
        report = evaluate_candidate("BTC-USDT", candles)
        self.assertFalse(report["execution_enabled"])
        self.assertEqual(report["windows_evaluated"], 3)
        self.assertIn("baseline", report["full_period"])
        self.assertIn("candidate", report["full_period"])
        self.assertIn("buy_and_hold_return_pct", report["full_period"])


if __name__ == "__main__":
    unittest.main()
