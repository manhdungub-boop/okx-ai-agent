import unittest
from unittest.mock import patch
from funding_universe import discover_funding_universe

class FundingUniverseTests(unittest.TestCase):
    def test_filters_to_live_linear_usdt_swaps_with_spot_and_turnover(self):
        responses = [
            {"data": [
                {"instId":"BTC-USDT-SWAP","state":"live","ctType":"linear","settleCcy":"USDT"},
                {"instId":"ETH-USDT-SWAP","state":"live","ctType":"linear","settleCcy":"USDT"},
                {"instId":"XRP-USDT-SWAP","state":"live","ctType":"inverse","settleCcy":"BTC"},
                {"instId":"DOGE-USDT-SWAP","state":"suspend","ctType":"linear","settleCcy":"USDT"},
            ]},
            {"data": [
                {"instId":"BTC-USDT","state":"live"},
                {"instId":"ETH-USDT","state":"live"},
            ]},
            {"data": [
                {"instId":"BTC-USDT-SWAP","volCcy24h":"900","last":"100000"},
                {"instId":"ETH-USDT-SWAP","volCcy24h":"2000","last":"3000"},
                {"instId":"XRP-USDT-SWAP","volCcy24h":"999999999","last":"1"},
                {"instId":"DOGE-USDT-SWAP","volCcy24h":"999999999","last":"0.1"},
            ]},
        ]
        with patch("funding_universe._get_json", side_effect=responses):
            self.assertEqual(discover_funding_universe(5_000_000, 10), ["BTC-USDT-SWAP", "ETH-USDT-SWAP"])

    def test_excludes_low_turnover_and_missing_spot(self):
        responses = [
            {"data": [{"instId":"BTC-USDT-SWAP","state":"live","ctType":"linear","settleCcy":"USDT"},{"instId":"SOL-USDT-SWAP","state":"live","ctType":"linear","settleCcy":"USDT"}]},
            {"data": [{"instId":"BTC-USDT","state":"live"}]},
            {"data": [{"instId":"BTC-USDT-SWAP","volCcy24h":"0.001","last":"100000"},{"instId":"SOL-USDT-SWAP","volCcy24h":"90000000","last":"100"}]},
        ]
        with patch("funding_universe._get_json", side_effect=responses):
            self.assertEqual(discover_funding_universe(5_000_000, 10), [])

    def test_rejects_invalid_parameters(self):
        with self.assertRaises(ValueError): discover_funding_universe(float("nan"), 10)
        with self.assertRaises(ValueError): discover_funding_universe("5000000", 10)
        with self.assertRaises(ValueError): discover_funding_universe(True, 10)
        with self.assertRaises(ValueError): discover_funding_universe(0, 101)

if __name__ == "__main__":
    unittest.main()
