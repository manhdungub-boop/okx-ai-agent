import unittest

from hybrid_backtest import (
    _historical_short_funding_pnl,
    _settle_trade,
    _fill_prices,
    run_backtest,
)


def flat_candles(count=220):
    return [
        {"open": 100.0, "high": 100.2, "low": 99.8, "close": 100.0, "volume": 1000.0}
        for _ in range(count)
    ]


class HybridBacktestTests(unittest.TestCase):
    def test_round_trip_charges_entry_and_exit_fees_and_slippage(self):
        result = _settle_trade("LONG", 100.0, 110.0, 1.0, 0.001, 0.0005, 0.0, 1.0)
        self.assertLess(result["net_pnl_usdt"], 10.0)
        self.assertGreater(result["fees_usdt"], 0.0)
        self.assertLess(result["effective_entry"], result["effective_exit"])

    def test_positive_funding_benefits_short_and_negative_funding_costs_short(self):
        receives = _settle_trade("SHORT", 100, 100, 1, 0, 0, 0.001, 8)
        pays = _settle_trade("SHORT", 100, 100, 1, 0, 0, -0.001, 8)
        self.assertGreater(receives["funding_pnl_usdt"], 0)
        self.assertLess(pays["funding_pnl_usdt"], 0)

    def test_historical_funding_only_counts_settlements_during_position(self):
        events = [
            {"timestamp": 1000, "rate": 0.001},
            {"timestamp": 1500, "rate": 0.0005},
            {"timestamp": 2000, "rate": -0.0002},
            {"timestamp": 2500, "rate": 0.001},
        ]
        pnl = _historical_short_funding_pnl(1000, 2000, 10000, events)
        self.assertAlmostEqual(pnl, 3.0)

    def test_flat_market_does_not_force_trades(self):
        result = run_backtest(flat_candles(), initial_equity_usdt=1000)
        self.assertEqual(result["trade_count"], 0)
        self.assertEqual(result["net_pnl_usdt"], 0)
        self.assertFalse(result["execution_enabled"])

    def test_invalid_fees_rejected(self):
        with self.assertRaises(ValueError):
            run_backtest(flat_candles(), fee_rate=-0.1)

    def test_short_and_long_fill_slippage_is_adverse(self):
        long_entry, long_exit = _fill_prices("LONG", 100.0, 110.0, 0.001)
        short_entry, short_exit = _fill_prices("SHORT", 100.0, 90.0, 0.001)
        self.assertGreater(long_entry, 100)
        self.assertLess(long_exit, 110)
        self.assertLess(short_entry, 100)
        self.assertGreater(short_exit, 90)


if __name__ == "__main__":
    unittest.main()
