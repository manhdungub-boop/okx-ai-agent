import unittest
from strategy_lab import STRATEGIES, _features, promotion_gate, run_strategy_lab


def candle(ts, price):
    return [str(ts), str(price), str(price * 1.01), str(price * 0.99), str(price),
            "100", "100", "100", "1"]


class StrategyLabTests(unittest.TestCase):
    def test_fixed_candidate_registry_is_small_and_explainable(self):
        self.assertEqual(set(STRATEGIES), {"baseline_ema_rsi_macd", "trend_pullback",
            "donchian_breakout", "bollinger_mean_reversion", "macd_regime_cross"})

    def test_features_reject_insufficient_history(self):
        self.assertIsNone(_features([candle(i, 100) for i in range(59)]))

    def test_features_reject_non_finite_prices(self):
        rows = [candle(i, 100 + i * 0.01) for i in range(60)]
        rows[-1][4] = "nan"
        self.assertIsNone(_features(rows))

    def test_constant_market_does_not_create_false_candidate_buy(self):
        rows = [candle(i, 100) for i in range(100)]
        for name, fn in STRATEGIES.items():
            signal = fn("BTC-USDT", rows)
            self.assertNotEqual(getattr(signal, "action", "HOLD"), "BUY", name)

    def test_promotion_gate_fails_closed_for_weak_strategy(self):
        weak = {"full_period": {"closed_trades": 2, "expectancy_usdt": -1,
            "profit_factor": 0.5, "max_drawdown_pct": 8,
            "total_return_pct": -2}, "positive_windows": 0,
            "chronological_windows": [{"excess_return_vs_buy_and_hold_pct": -1}] * 3}
        self.assertFalse(promotion_gate(weak, weak)["passed"])
        self.assertEqual(promotion_gate(weak, weak)["status"], "RESEARCH_ONLY")

    def test_lab_requires_chronological_history_length(self):
        with self.assertRaises(ValueError):
            run_strategy_lab({"BTC-USDT": [candle(i, 100) for i in range(2219)]})

if __name__ == "__main__": unittest.main()
