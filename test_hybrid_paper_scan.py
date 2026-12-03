import unittest
from unittest.mock import patch
from hybrid_paper_scan import scan_markets

def downtrend_candles():
    closes = [150.0]
    for i in range(99):
        closes.append(closes[-1] + (0.45 if i % 2 == 0 else -0.75))
    volumes = [100.0] * 99 + [200.0]
    return [["0", str(c), str(c * 1.002), str(c * 0.998), str(c), str(v), "0", "0", "1"]
            for c, v in zip(closes, volumes)]

class HybridPaperScanTests(unittest.TestCase):
    def setUp(self):
        self.candles = downtrend_candles()
        self.universe = [{"instId": "BTC-USDT", "quote_volume": 10000000}]
        self.fetch = lambda inst_id, limit: self.candles
    def test_short_requires_live_swap_and_current_funding(self):
        report = scan_markets(self.universe, {"BTC-USDT-SWAP"}, self.fetch, lambda _: 0.0001)
        signal = report["signals"][0]
        self.assertEqual(signal["action"], "FUTURES_SHORT_PAPER")
        self.assertEqual(signal["swap_inst_id"], "BTC-USDT-SWAP")
        self.assertEqual(signal["current_funding_rate"], 0.0001)
        self.assertEqual(report["orders_submitted"], 0)
        self.assertFalse(report["execution_enabled"])
    def test_missing_swap_blocks_short(self):
        report = scan_markets(self.universe, set(), self.fetch, lambda _: 0.0001)
        self.assertEqual(report["signals"][0]["action"], "NO_TRADE")
    def test_missing_funding_blocks_short(self):
        report = scan_markets(self.universe, {"BTC-USDT-SWAP"}, self.fetch, lambda _: None)
        self.assertEqual(report["signals"][0]["action"], "NO_TRADE")
    def test_spot_swap_disagreement_blocks_short(self):
        rising = [["0", str(100+i), str(101+i), str(99+i), str(100+i), "200", "0", "0", "1"]
                  for i in range(120)]
        calls = {"n": 0}
        def fetch(inst_id, limit):
            calls["n"] += 1
            return self.candles if calls["n"] == 1 else rising
        report = scan_markets(self.universe, {"BTC-USDT-SWAP"}, fetch, lambda _: 0.0001)
        self.assertEqual(report["signals"][0]["action"], "NO_TRADE")
    def test_misaligned_spot_swap_candles_block_short(self):
        calls = {"n": 0}
        def fetch(inst_id, limit):
            calls["n"] += 1
            rows = [row[:] for row in self.candles]
            if calls["n"] == 2:
                rows[-1][0] = "different-hour"
            return rows
        report = scan_markets(self.universe, {"BTC-USDT-SWAP"}, fetch, lambda _: 0.0001)
        self.assertEqual(report["signals"][0]["action"], "NO_TRADE")
    def test_non_finite_funding_blocks_short(self):
        report = scan_markets(self.universe, {"BTC-USDT-SWAP"}, self.fetch, lambda _: float("nan"))
        self.assertEqual(report["signals"][0]["action"], "NO_TRADE")
        self.assertIsNone(report["signals"][0]["current_funding_rate"])
    def test_stablecoin_base_is_excluded(self):
        report = scan_markets([{"instId": "RLUSD-USDT"}], set(), self.fetch, lambda _: None)
        self.assertEqual(report["markets_evaluated"], 0)
        self.assertEqual(report["markets_excluded"][0]["reason"], "STABLECOIN_BASE_ASSET")
    def test_exit_signal_requires_verified_paper_position(self):
        from hybrid_regime_router import HybridDecision
        exit_decision = HybridDecision("BTC-USDT", "RANGE", "MEAN_REVERSION", "SPOT_EXIT_PAPER",
                                       "EXIT_LONG", 100.0, 55.0, 1.0, "exit candidate")
        with patch("hybrid_paper_scan.route_hybrid_signal", return_value=exit_decision):
            report = scan_markets(self.universe, set(), self.fetch, lambda _: None)
        self.assertEqual(report["signals"][0]["action"], "NO_TRADE")
        self.assertEqual(report["signals"][0]["side"], "FLAT")
    def test_bad_instrument_rejected(self):
        report = scan_markets([{"instId": "BTC-USDC"}], set(), self.fetch, lambda _: None)
        self.assertEqual(report["markets_evaluated"], 0)
        self.assertEqual(report["market_data_failures"][0]["error"], "UNSUPPORTED_SPOT_INSTRUMENT")

if __name__ == "__main__": unittest.main()