import unittest
from unittest.mock import patch

from backtest import run_backtest


def candle(open_price=100.0, close=100.0):
    return ["0", str(open_price), str(max(open_price, close) * 1.01),
            str(min(open_price, close) * 0.99), str(close), "0", "0", "0", "1"]


class BacktestTests(unittest.TestCase):
    def test_requires_warmup_history(self):
        with self.assertRaises(ValueError):
            run_backtest([candle()] * 60)

    def test_rejects_invalid_cost_parameters(self):
        with self.assertRaises(ValueError):
            run_backtest([candle()] * 61, fee_rate=1.0)

    def test_signal_fills_on_next_bar_open_and_closes_position(self):
        candles = [candle() for _ in range(62)]
        candles[60] = candle(open_price=100.0, close=102.0)
        candles[61] = candle(open_price=110.0, close=111.0)

        def fake_signal(_inst_id, history):
            if len(history) == 60:
                return type("Signal", (), {"action": "BUY"})()
            if len(history) == 61:
                return type("Signal", (), {"action": "SELL"})()
            return None

        with patch("backtest.analyze", side_effect=fake_signal):
            report = run_backtest(candles, initial_balance=1000.0, fee_rate=0.001,
                                  slippage_rate=0.0, allocation_pct=10.0)
        self.assertEqual(report["closed_trades"], 1)
        self.assertAlmostEqual(report["trades"][0]["entry_price"], 100.0)
        self.assertAlmostEqual(report["trades"][0]["exit_price"], 110.0)
        self.assertGreater(report["realized_pnl_usdt"], 0)

    def test_open_position_is_marked_to_market_with_exit_costs(self):
        candles = [candle() for _ in range(62)]

        def fake_signal(_inst_id, history):
            if len(history) == 60:
                return type("Signal", (), {"action": "BUY"})()
            return None

        with patch("backtest.analyze", side_effect=fake_signal):
            report = run_backtest(candles, fee_rate=0.001, slippage_rate=0.001)
        self.assertIsNotNone(report["open_position"])
        self.assertLess(report["final_equity_usdt"], 1000.0)
        self.assertLess(report["unrealized_pnl_usdt"], 0)


if __name__ == "__main__":
    unittest.main()
