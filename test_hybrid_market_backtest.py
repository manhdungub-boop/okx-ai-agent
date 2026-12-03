import unittest

from hybrid_market_backtest import parse_candle


class HybridMarketBacktestTests(unittest.TestCase):
    def test_parses_okx_public_candle_row(self):
        row = ["1760000000000", "100", "105", "99", "103", "1200", "1200", "123600", "1"]
        candle = parse_candle(row)
        self.assertEqual(candle["timestamp"], 1760000000000)
        self.assertEqual(candle["open"], 100.0)
        self.assertEqual(candle["close"], 103.0)
        self.assertEqual(candle["confirm"], "1")

    def test_rejects_short_candle_row(self):
        with self.assertRaises(ValueError):
            parse_candle(["1760000000000", "100"])


if __name__ == "__main__":
    unittest.main()
