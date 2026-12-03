import json
import tempfile
import unittest
from pathlib import Path

from funding_history import append_unique_jsonl, fetch_funding_history, normalize_history_rows


class FundingHistoryTests(unittest.TestCase):
    def test_normalizes_forecast_and_realized_as_separate_fields(self):
        rows = [{
            "instId": "BTC-USDT-SWAP", "fundingTime": "1796284800000",
            "fundingRate": "0.00012", "realizedRate": "0.00010",
            "formulaType": "withRate", "method": "next_period",
        }]
        result = normalize_history_rows("BTC-USDT-SWAP", rows, "2026-12-03T09:00:00+00:00")
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["reportedFundingRate"], 0.00012)
        self.assertIsNone(result[0]["forecastFundingRate"])
        self.assertEqual(result[0]["realizedFundingRate"], 0.00010)
        self.assertEqual(result[0]["mode"], "RESEARCH_PAPER_ONLY")
        self.assertFalse(result[0]["ordersEnabled"])

    def test_history_rate_is_never_scored_without_original_publication_timestamp(self):
        rows = [{
            "instId": "BTC-USDT-SWAP", "fundingTime": "1796284800000",
            "fundingRate": "0.00012", "realizedRate": "0.00012",
            "method": "next_period",
        }]
        result = normalize_history_rows("BTC-USDT-SWAP", rows, "2026-12-03T09:00:00+00:00")
        self.assertEqual(result[0]["reportedFundingRate"], 0.00012)
        self.assertIsNone(result[0]["forecastFundingRate"])
        self.assertEqual(result[0]["realizedFundingRate"], 0.00012)

    def test_skips_invalid_rows_and_other_instruments(self):
        rows = [
            {"instId": "ETH-USDT-SWAP", "fundingTime": "1796284800000", "fundingRate": "0.1"},
            {"instId": "BTC-USDT-SWAP", "fundingTime": "bad", "fundingRate": "0.1"},
            {"instId": "BTC-USDT-SWAP", "fundingTime": "1796284800000", "fundingRate": "NaN"},
        ]
        self.assertEqual(normalize_history_rows("BTC-USDT-SWAP", rows, "2026-12-03T09:00:00+00:00"), [])

    def test_fetch_uses_public_endpoint_and_limit(self):
        calls = []
        def fake_get(endpoint, params):
            calls.append((endpoint, params))
            return [{"instId": "BTC-USDT-SWAP", "fundingTime": "1796284800000", "realizedRate": "0.0001"}]
        result = fetch_funding_history(
            "BTC-USDT-SWAP", getter=fake_get, limit=100,
            collected_at="2026-12-03T09:00:00+00:00",
        )
        self.assertEqual(calls, [("/api/v5/public/funding-rate-history", {"instId": "BTC-USDT-SWAP", "limit": "100"})])
        self.assertEqual(len(result), 1)

    def test_rejects_wrong_instrument_type_and_limit(self):
        with self.assertRaises(ValueError):
            fetch_funding_history("BTC-USDT", getter=lambda *_: [])
        with self.assertRaises(ValueError):
            fetch_funding_history("BTC-USDT-SWAP", getter=lambda *_: [], limit=401)

    def test_jsonl_append_is_deduplicated_and_does_not_rewrite(self):
        item = {
            "instId": "BTC-USDT-SWAP", "fundingTimeMs": 1796284800000,
            "forecastFundingRate": 0.0001, "realizedFundingRate": 0.00009,
            "mode": "RESEARCH_PAPER_ONLY", "ordersEnabled": False,
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "history.jsonl"
            self.assertEqual(append_unique_jsonl(path, [item, item]), 1)
            original = path.read_text(encoding="utf-8")
            self.assertEqual(append_unique_jsonl(path, [item]), 0)
            self.assertEqual(path.read_text(encoding="utf-8"), original)
            self.assertEqual(json.loads(original)["instId"], "BTC-USDT-SWAP")


if __name__ == "__main__":
    unittest.main()
