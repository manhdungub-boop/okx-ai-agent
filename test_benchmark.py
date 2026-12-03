import unittest

from benchmark import buy_and_hold_benchmark


def candle(open_price=100.0, close=100.0):
    return ["0", str(open_price), str(max(open_price, close) * 1.01),
            str(min(open_price, close) * 0.99), str(close), "0", "0", "0", "1"]


class BuyAndHoldBenchmarkTests(unittest.TestCase):
    def test_same_allocation_and_costs_are_applied_at_entry_and_exit(self):
        candles = [candle() for _ in range(62)]
        candles[60] = candle(open_price=100.0, close=100.0)
        candles[61] = candle(open_price=120.0, close=120.0)
        report = buy_and_hold_benchmark(
            candles, initial_balance=1000.0, fee_rate=0.001,
            slippage_rate=0.0, allocation_pct=10.0, start_index=60,
        )
        self.assertEqual(report["allocation_pct"], 10.0)
        self.assertAlmostEqual(report["entry_price"], 100.0)
        self.assertAlmostEqual(report["exit_mark_price"], 120.0)
        self.assertGreater(report["return_pct"], 0.0)

    def test_rejects_invalid_window_or_price(self):
        with self.assertRaises(ValueError):
            buy_and_hold_benchmark([candle()] * 61, start_index=60)
        candles = [candle()] * 62
        candles[60] = candle(open_price=0.0)
        with self.assertRaises(ValueError):
            buy_and_hold_benchmark(candles, start_index=60)


if __name__ == "__main__":
    unittest.main()
