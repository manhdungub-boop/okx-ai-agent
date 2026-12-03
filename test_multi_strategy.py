import unittest
from unittest.mock import patch
from strategies.mean_reversion import mean_reversion_signal
from strategies.donchian_breakout import donchian_breakout_signal
from multi_strategy_experiment import evaluate_all, MINIMUM_CANDLES

def candle(close, high=None, low=None):
    high = high if high is not None else close * 1.01
    low = low if low is not None else close * 0.99
    return ["0", str(close), str(high), str(low), str(close), "0", "0", "0", "1"]

class StrategyCandidateTests(unittest.TestCase):
    def test_mean_reversion_insufficient_history(self):
        self.assertIsNone(mean_reversion_signal("BTC-USDT", [candle(100)] * 29))

    def test_mean_reversion_flat_holds(self):
        self.assertEqual(mean_reversion_signal("BTC-USDT", [candle(100)] * 40).action, "HOLD")

    def test_breakout_insufficient_history(self):
        self.assertIsNone(donchian_breakout_signal("BTC-USDT", [candle(100)] * 59))

    def test_breakout_detects_upside_break(self):
        rows = [candle(100 + i * 0.1) for i in range(60)]
        rows[-1] = candle(120, high=121, low=119)
        self.assertEqual(donchian_breakout_signal("BTC-USDT", rows).action, "BUY")

    def test_multi_strategy_keeps_execution_disabled(self):
        rows = [candle(100 + i * 0.001) for i in range(MINIMUM_CANDLES)]
        fake_metrics = {
            "total_return_pct": 0.1, "realized_pnl_usdt": 1.0,
            "closed_trades": 1, "win_rate_pct": 100.0,
            "profit_factor": "infinite", "expectancy_usdt": 1.0,
            "max_drawdown_pct": 0.0,
        }
        with patch("multi_strategy_experiment.run_backtest", return_value=fake_metrics) as run, \
             patch("multi_strategy_experiment.buy_and_hold_benchmark", return_value={"return_pct": 0.5}):
            result = evaluate_all("BTC-USDT", rows)
        self.assertFalse(result["execution_enabled"])
        self.assertEqual(set(result["strategies"]), {
            "baseline", "time_series_momentum", "mean_reversion",
            "donchian_breakout", "regime_router"
        })
        self.assertEqual(result["windows_evaluated"], 12)
        self.assertEqual(run.call_count, 5 * 12)
        for report in result["strategies"].values():
            self.assertFalse(report["execution_enabled"])
            self.assertEqual(len(report["chronological_windows"]), 12)
            self.assertAlmostEqual(report["compounded_window_return_pct"], (1.001 ** 12 - 1) * 100)

if __name__ == "__main__":
    unittest.main()
