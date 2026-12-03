import unittest

from hybrid_strategy import evaluate_hybrid_signal


def candles_for_trend(direction: int, count: int = 240):
    rows = []
    price = 100.0
    for i in range(count):
        oscillation = 0.004 if i % 2 == 0 else -0.004
        price *= 1.0 + direction * 0.002 + oscillation
        rows.append({
            "open": price * 0.999, "high": price * 1.002,
            "low": price * 0.998, "close": price,
            "volume": 2000.0 if i == count - 1 else 1000.0,
        })
    return rows


class HybridStrategyTests(unittest.TestCase):
    def test_uptrend_routes_to_spot_long_and_caps_notional(self):
        result = evaluate_hybrid_signal(candles_for_trend(1), 10000)
        self.assertEqual(result["strategy"], "SPOT_LONG")
        self.assertEqual(result["side"], "LONG")
        self.assertLessEqual(result["risk"]["notional_usdt"], 1000.000001)
        self.assertFalse(result["execution_enabled"])
        self.assertEqual(result["risk"]["leverage"], 1)

    def test_downtrend_routes_to_futures_short(self):
        result = evaluate_hybrid_signal(candles_for_trend(-1), 10000)
        self.assertEqual(result["strategy"], "FUTURES_SHORT")
        self.assertEqual(result["side"], "SHORT")
        self.assertGreater(result["risk"]["stop_price"], result["indicators"]["close"])
        self.assertFalse(result["execution_enabled"])

    def test_insufficient_history_rejected(self):
        with self.assertRaises(ValueError):
            evaluate_hybrid_signal(candles_for_trend(1, 199), 1000)

    def test_invalid_equity_rejected(self):
        with self.assertRaises(ValueError):
            evaluate_hybrid_signal(candles_for_trend(1), 0)

    def test_risk_configuration_cannot_exceed_one_percent(self):
        with self.assertRaises(ValueError):
            evaluate_hybrid_signal(candles_for_trend(1), 1000, {"risk_per_trade": 0.02})


if __name__ == "__main__":
    unittest.main()
