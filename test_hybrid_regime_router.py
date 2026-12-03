import unittest
from hybrid_regime_router import route_hybrid_signal

def make_candles(closes, volumes=None):
    volumes = volumes or [100.0] * len(closes)
    return [["0", str(c), str(c * 1.002), str(c * 0.998), str(c), str(v), "0", "0", "1"]
            for c, v in zip(closes, volumes)]

class HybridRegimeRouterTests(unittest.TestCase):
    def test_insufficient_history_fails_closed(self):
        d = route_hybrid_signal("BTC-USDT", make_candles([100.0] * 64))
        self.assertEqual(d.action, "NO_TRADE")
        self.assertFalse(d.execution_enabled)
    def test_uptrend_can_only_create_spot_paper_candidate(self):
        d = route_hybrid_signal("BTC-USDT", make_candles([100.0 + i * 0.5 for i in range(100)]))
        self.assertEqual(d.regime, "UPTREND")
        self.assertIn(d.action, {"SPOT_LONG_PAPER", "SPOT_EXIT_PAPER", "NO_TRADE"})
        self.assertNotEqual(d.action, "FUTURES_SHORT_PAPER")
        self.assertFalse(d.execution_enabled)
    def test_downtrend_without_volume_confirmation_does_not_short(self):
        closes = [150.0]
        for i in range(99):
            closes.append(closes[-1] + (0.45 if i % 2 == 0 else -0.75))
        d = route_hybrid_signal("BTC-USDT", make_candles(closes))
        self.assertEqual(d.regime, "DOWNTREND")
        self.assertEqual(d.action, "NO_TRADE")
    def test_downtrend_short_requires_full_confirmation(self):
        closes = [150.0]
        for i in range(99):
            closes.append(closes[-1] + (0.45 if i % 2 == 0 else -0.75))
        volumes = [100.0] * 99 + [200.0]
        d = route_hybrid_signal("BTC-USDT", make_candles(closes, volumes))
        self.assertEqual(d.regime, "DOWNTREND")
        self.assertEqual(d.action, "FUTURES_SHORT_PAPER")
        self.assertEqual(d.side, "SHORT")
        self.assertFalse(d.execution_enabled)
    def test_extreme_volatility_blocks_all_candidates(self):
        rows = []
        for i in range(100):
            c = 100.0 + (10.0 if i % 2 else 0.0)
            rows.append(["0", str(c), "115", "85", str(c), "100", "0", "0", "1"])
        d = route_hybrid_signal("BTC-USDT", rows)
        self.assertEqual(d.regime, "HIGH_VOLATILITY")
        self.assertEqual(d.action, "NO_TRADE")
    def test_invalid_price_fails_closed(self):
        rows = make_candles([100.0] * 100)
        rows[-1][4] = "nan"
        d = route_hybrid_signal("BTC-USDT", rows)
        self.assertEqual(d.action, "NO_TRADE")

if __name__ == "__main__": unittest.main()