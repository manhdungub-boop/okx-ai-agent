import math
import unittest

from hybrid_strategy import evaluate_hybrid_signal


def candles_for_trend(direction: int, count: int = 240):
    rows = []
    price = 100.0
    for i in range(count):
        trend = 0.0007 if direction > 0 else -0.0003
        change = trend + 0.006 * math.sin(i * 2 * math.pi / 12)
        if i >= count - 4:
            change += direction * 0.003
        previous = price
        price *= 1.0 + change
        rows.append({
            "open": previous,
            "high": max(previous, price) * 1.002,
            "low": min(previous, price) * 0.998,
            "close": price,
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
