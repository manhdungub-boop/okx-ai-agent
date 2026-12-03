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

    def test_paper_buy_and_sell_are_virtual_only(self):
        from agent import Signal, apply_paper_trade
        ledger = {"cash_usdt": 1000.0, "positions": {}, "signals": [], "closed_trades": []}
        buy = Signal("BTC-USDT", "BUY", 100.0, 55.0, 101.0, 99.0, 0.2, 2.0, "test")
        result = apply_paper_trade(buy, ledger)
        self.assertTrue(result.startswith("PAPER BUY"))
        self.assertIn("BTC-USDT", ledger["positions"])
        cash_after_buy = ledger["cash_usdt"]
        sell = Signal("BTC-USDT", "SELL", 110.0, 40.0, 98.0, 99.0, -0.2, 2.0, "test")
        result = apply_paper_trade(sell, ledger)
        self.assertTrue(result.startswith("PAPER SELL"))
        self.assertNotIn("BTC-USDT", ledger["positions"])
        self.assertGreater(ledger["cash_usdt"], cash_after_buy)
        self.assertEqual(len(ledger["closed_trades"]), 1)

    def test_universe_rejects_stock_category(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"XNVDA","instCategory":"3","instId":"XNVDA-USDT"}
        ticker = {"last":"100","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_rejects_stablecoin_base(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"USDC","instCategory":"1","instId":"USDC-USDT"}
        ticker = {"last":"1","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_accepts_crypto_category_with_volume(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"BTC","instCategory":"1","instId":"BTC-USDT"}
        ticker = {"last":"60000","volCcy24h":"5000000"}
        self.assertTrue(is_eligible_crypto_spot(item,ticker,1000000))

    def test_universe_rejects_unknown_category(self):
        from agent import is_eligible_crypto_spot
        item = {"state":"live","quoteCcy":"USDT","baseCcy":"BTC","instCategory":"","instId":"BTC-USDT"}
        ticker = {"last":"60000","volCcy24h":"5000000"}
        self.assertFalse(is_eligible_crypto_spot(item,ticker,1000000))

if __name__ == "__main__":
    unittest.main()
