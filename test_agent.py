import unittest
from agent import analyze, ema, rsi

def candle(close):
    return ["0", "0", str(close * 1.01), str(close * 0.99), str(close), "0", "0", "0", "1"]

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

if __name__ == "__main__":
    unittest.main()
