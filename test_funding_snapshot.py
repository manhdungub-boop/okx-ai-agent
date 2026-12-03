import json
import tempfile
import unittest
from pathlib import Path

from funding_snapshot import append_unique_jsonl, collect_snapshots, normalize_snapshot


class FundingSnapshotTests(unittest.TestCase):
    def test_current_period_maps_current_rate_to_current_settlement(self):
        row = normalize_snapshot(
            "BTC-USDT-SWAP",
            {"method": "current_period", "fundingRate": "0.001", "fundingTime": "2000", "nextFundingRate": "0.9", "nextFundingTime": "3000", "ts": "1000"},
            observed_at_ms=1500,
        )
        self.assertEqual(row["forecastRateField"], "fundingRate")
        self.assertEqual(row["targetFundingTimeMs"], 2000)
        self.assertEqual(row["forecastFundingRate"], 0.001)
        self.assertEqual(row["spotInstId"], "BTC-USDT")
        self.assertFalse(row["ordersEnabled"])

    def test_next_period_maps_next_rate_to_next_settlement(self):
        row = normalize_snapshot(
            "ETH-USDT-SWAP",
            {"method": "next_period", "fundingRate": "0.001", "fundingTime": "2000", "nextFundingRate": "0.002", "nextFundingTime": "3000", "ts": "1000"},
            observed_at_ms=1500,
        )
        self.assertEqual(row["forecastRateField"], "nextFundingRate")
        self.assertEqual(row["forecastTargetField"], "nextFundingTime")
        self.assertEqual(row["targetFundingTimeMs"], 3000)
        self.assertEqual(row["forecastFundingRate"], 0.002)

    def test_unknown_method_fails_closed_without_forecast(self):
        row = normalize_snapshot("SOL-USDT-SWAP", {"fundingRate": "0.001", "fundingTime": "2000"}, observed_at_ms=1000)
        self.assertIsNone(row["forecastRateField"])
        self.assertIsNone(row["forecastFundingRate"])
        self.assertIsNone(row["targetFundingTimeMs"])

    def test_expired_settlement_is_not_forecast(self):
        row = normalize_snapshot(
            "BTC-USDT-SWAP",
            {"method": "current_period", "fundingRate": "0.001", "fundingTime": "1000"},
            observed_at_ms=1000,
        )
        self.assertIsNone(row["forecastFundingRate"])
        self.assertIsNone(row["targetFundingTimeMs"])

    def test_invalid_instrument_rejected(self):
        with self.assertRaises(ValueError):
            normalize_snapshot("BTC-USDT", {}, observed_at_ms=1000)

    def test_collect_uses_public_endpoints_and_captures_market_context(self):
        calls = []
        def fake_get(endpoint, params):
            calls.append((endpoint, params))
            if endpoint == "/api/v5/market/tickers" and params["instType"] == "SWAP":
                return [{"instId": "BTC-USDT-SWAP", "bidPx": "99", "askPx": "101", "bidSz": "2", "askSz": "3"}]
            if endpoint == "/api/v5/market/tickers":
                return [{"instId": "BTC-USDT", "bidPx": "98", "askPx": "102"}]
            if endpoint == "/api/v5/public/funding-rate":
                return [{"instId": "BTC-USDT-SWAP", "method": "next_period", "nextFundingRate": "0.0002", "nextFundingTime": "3000", "ts": "2000"}]
            if endpoint == "/api/v5/public/mark-price":
                return [{"instId": "BTC-USDT-SWAP", "markPx": "100"}]
            raise AssertionError(endpoint)
        result = collect_snapshots(["BTC-USDT-SWAP"], getter=fake_get, clock_ms=lambda: 2500)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["swapTopOfBook"]["bidPx"], 99)
        self.assertEqual(result[0]["spotTopOfBook"]["askPx"], 102)
        self.assertEqual(result[0]["markPrice"], 100)
        self.assertEqual(result[0]["exchangeTsMs"], 2000)
        self.assertEqual(result[0]["observedAtMs"], 2500)
        self.assertEqual(len(calls), 4)

    def test_jsonl_append_deduplicates_same_instrument_observation(self):
        row = {"instId": "BTC-USDT-SWAP", "observedAtMs": 1000, "ordersEnabled": False}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "snapshots.jsonl"
            self.assertEqual(append_unique_jsonl(path, [row, row]), 1)
            original = path.read_text()
            self.assertEqual(append_unique_jsonl(path, [row]), 0)
            self.assertEqual(path.read_text(), original)
            self.assertEqual(json.loads(original)["instId"], "BTC-USDT-SWAP")


if __name__ == "__main__":
    unittest.main()
