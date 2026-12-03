import unittest

from funding_forecast_eval import evaluate_records


class FundingForecastEvaluationTests(unittest.TestCase):
    def test_persistence_and_ewma_use_only_prior_realized_rates(self):
        rows = [
            {"instId": "BTC-USDT-SWAP", "fundingTimeMs": 3, "realizedFundingRate": -0.001, "forecastFundingRate": -0.0008, "method": "next_period"},
            {"instId": "BTC-USDT-SWAP", "fundingTimeMs": 1, "realizedFundingRate": 0.001, "forecastFundingRate": 0.0009, "method": "next_period"},
            {"instId": "BTC-USDT-SWAP", "fundingTimeMs": 2, "realizedFundingRate": 0.003, "forecastFundingRate": 0.0028, "method": "next_period"},
        ]
        result = evaluate_records(rows, ewma_alpha=0.2)
        item = result["instruments"]["BTC-USDT-SWAP"]
        self.assertEqual(item["persistence"]["sampleCount"], 2)
        self.assertAlmostEqual(item["persistence"]["mae"], 0.003)
        self.assertEqual(item["ewma"]["sampleCount"], 2)
        self.assertEqual(item["okxArchivedForecast"]["sampleCount"], 3)
        self.assertFalse(result["ordersEnabled"])

    def test_baselines_do_not_use_same_row_archived_forecast_as_input(self):
        base = [
            {"instId": "ETH-USDT-SWAP", "fundingTimeMs": 1, "realizedFundingRate": 0.001, "forecastFundingRate": 0.001, "method": "next_period"},
            {"instId": "ETH-USDT-SWAP", "fundingTimeMs": 2, "realizedFundingRate": 0.002, "forecastFundingRate": 0.002, "method": "next_period"},
            {"instId": "ETH-USDT-SWAP", "fundingTimeMs": 3, "realizedFundingRate": 0.003, "forecastFundingRate": 0.003, "method": "next_period"},
        ]
        changed = [dict(row, forecastFundingRate=0.9) for row in base]
        a = evaluate_records(base)["instruments"]["ETH-USDT-SWAP"]
        b = evaluate_records(changed)["instruments"]["ETH-USDT-SWAP"]
        self.assertEqual(a["persistence"], b["persistence"])
        self.assertEqual(a["ewma"], b["ewma"])
        self.assertNotEqual(a["okxArchivedForecast"], b["okxArchivedForecast"])

    def test_historical_reported_rate_without_forecast_timestamp_is_not_scored(self):
        rows = [{
            "instId": "BTC-USDT-SWAP", "fundingTimeMs": 1,
            "realizedFundingRate": 0.001, "forecastFundingRate": None,
            "reportedFundingRate": 0.001, "method": "next_period",
        }]
        result = evaluate_records(rows)
        metrics = result["instruments"]["BTC-USDT-SWAP"]["okxArchivedForecast"]
        self.assertEqual(metrics["sampleCount"], 0)
        self.assertIsNone(metrics["mae"])

    def test_deduplicates_settlement_timestamps(self):
        rows = [
            {"instId": "SOL-USDT-SWAP", "fundingTimeMs": 1, "realizedFundingRate": 0.001},
            {"instId": "SOL-USDT-SWAP", "fundingTimeMs": 1, "realizedFundingRate": 0.9},
            {"instId": "SOL-USDT-SWAP", "fundingTimeMs": 2, "realizedFundingRate": 0.002},
        ]
        result = evaluate_records(rows)
        self.assertEqual(result["instruments"]["SOL-USDT-SWAP"]["settlementCount"], 2)
        self.assertEqual(result["instruments"]["SOL-USDT-SWAP"]["persistence"]["sampleCount"], 1)

    def test_invalid_alpha_rejected(self):
        with self.assertRaises(ValueError):
            evaluate_records([], ewma_alpha=0)

    def test_insufficient_history_returns_null_metrics(self):
        result = evaluate_records([{
            "instId": "BTC-USDT-SWAP", "fundingTimeMs": 1,
            "realizedFundingRate": 0.001,
        }])
        metrics = result["instruments"]["BTC-USDT-SWAP"]["persistence"]
        self.assertEqual(metrics["sampleCount"], 0)
        self.assertIsNone(metrics["mae"])


if __name__ == "__main__":
    unittest.main()
