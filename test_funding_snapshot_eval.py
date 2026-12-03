import unittest

from funding_snapshot_eval import evaluate_snapshots


class FundingSnapshotEvaluationTests(unittest.TestCase):
    def test_joins_only_exact_instrument_and_settlement_time(self):
        snapshots = [
            {"instId": "BTC-USDT-SWAP", "forecastFundingRate": 0.001, "forecastRateField": "fundingRate", "observedAtMs": 100, "targetFundingTimeMs": 200},
            {"instId": "BTC-USDT-SWAP", "forecastFundingRate": 0.002, "forecastRateField": "fundingRate", "observedAtMs": 100, "targetFundingTimeMs": 300},
        ]
        history = [
            {"instId": "BTC-USDT-SWAP", "fundingTimeMs": 200, "realizedFundingRate": 0.0008},
            {"instId": "BTC-USDT-SWAP", "fundingTimeMs": 300, "realizedFundingRate": 0.0018},
        ]
        result = evaluate_snapshots(snapshots, history)
        self.assertEqual(result["candidateForecasts"], 2)
        self.assertEqual(result["matchedSettlements"], 2)
        self.assertAlmostEqual(result["metrics"]["BTC-USDT-SWAP|fundingRate"]["mae"], 0.0002)

    def test_rejects_forecast_observed_at_or_after_settlement(self):
        snapshots = [
            {"instId": "BTC-USDT-SWAP", "forecastFundingRate": 0.1, "observedAtMs": 200, "targetFundingTimeMs": 200},
            {"instId": "BTC-USDT-SWAP", "forecastFundingRate": 0.1, "observedAtMs": 201, "targetFundingTimeMs": 200},
        ]
        result = evaluate_snapshots(snapshots, [])
        self.assertEqual(result["candidateForecasts"], 0)
        self.assertEqual(result["rejectedObservations"], 2)

    def test_requires_exact_instrument_and_target_timestamp(self):
        snapshots = [{"instId": "BTC-USDT-SWAP", "forecastFundingRate": 0.001, "observedAtMs": 100, "targetFundingTimeMs": 200}]
        history = [{"instId": "ETH-USDT-SWAP", "fundingTimeMs": 200, "realizedFundingRate": 0.001}]
        result = evaluate_snapshots(snapshots, history)
        self.assertEqual(result["matchedSettlements"], 0)
        self.assertEqual(result["unmatchedForecasts"], 1)

    def test_ignores_invalid_or_missing_rates(self):
        snapshots = [{"instId": "BTC-USDT-SWAP", "forecastFundingRate": "NaN", "observedAtMs": 100, "targetFundingTimeMs": 200}]
        result = evaluate_snapshots(snapshots, [])
        self.assertEqual(result["candidateForecasts"], 0)
        self.assertEqual(result["rejectedObservations"], 1)

    def test_empty_dataset_returns_null_metrics_and_paper_mode(self):
        result = evaluate_snapshots([], [])
        self.assertEqual(result["metrics"], {})
        self.assertFalse(result["ordersEnabled"])


if __name__ == "__main__":
    unittest.main()
