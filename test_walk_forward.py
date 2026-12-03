import unittest

from walk_forward import chronological_windows, evaluate_asset


def candle(close=100.0):
    return ["0", str(close), str(close * 1.01), str(close * 0.99), str(close), "0", "0", "0", "1"]


class WalkForwardTests(unittest.TestCase):
    def test_creates_three_ordered_windows_with_warmup_overlap(self):
        candles = [candle(float(i + 100)) for i in range(2160)]
        windows = chronological_windows(candles)
        self.assertEqual(len(windows), 3)
        self.assertEqual([len(item[2]) for item in windows], [720, 720, 720])
        self.assertEqual(windows[0][1], windows[1][0] + 60)
        self.assertEqual(windows[1][1], windows[2][0] + 60)
        self.assertEqual(windows[0][2][-1], windows[1][2][59])

    def test_rejects_insufficient_history(self):
        with self.assertRaises(ValueError):
            chronological_windows([candle()] * 2159)

    def test_evaluation_reports_each_window_without_optimizing(self):
        candles = [candle()] * 2160
        report = evaluate_asset("BTC-USDT", candles)
        self.assertEqual(report["windows_evaluated"], 3)
        self.assertEqual(report["positive_windows"], 0)
        self.assertEqual(report["full_period"]["closed_trades"], 0)
        self.assertIn("no parameter optimization", report["methodology"])


if __name__ == "__main__":
    unittest.main()
