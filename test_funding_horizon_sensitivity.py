import unittest

from funding_horizon_sensitivity import evaluate_horizons


class HorizonSensitivityTests(unittest.TestCase):
    def setUp(self):
        self.now_ms = 1_800_000_000_000
        next_time = self.now_ms + 60 * 60 * 1000
        self.current = {
            "fundingRate": "0.003",
            "fundingTime": str(next_time - 8 * 60 * 60 * 1000),
            "nextFundingTime": str(next_time),
        }
        base = 1_700_000_000_000
        self.history = [
            {
                "fundingTime": str(base + i * 8 * 60 * 60 * 1000),
                "realizedRate": "0.003",
            }
            for i in range(12)
        ]

    def test_counts_future_settlements_for_each_horizon(self):
        rows = evaluate_horizons(
            "BTC-USDT-SWAP", self.current, self.history, now_ms=self.now_ms
        )
        self.assertEqual(
            [row["holding_horizon_hours"] for row in rows], [24.0, 72.0, 168.0]
        )
        self.assertEqual(
            [row["projected_settlements"] for row in rows], [3, 9, 21]
        )
        self.assertTrue(all(row["execution_enabled"] is False for row in rows))

    def test_one_time_cost_and_basis_stress_are_constant(self):
        rows = evaluate_horizons(
            "BTC-USDT-SWAP", self.current, self.history, now_ms=self.now_ms
        )
        self.assertEqual(len({row["round_trip_cost_pct"] for row in rows}), 1)
        self.assertEqual(len({row["basis_stress_bps"] for row in rows}), 1)
        self.assertTrue(
            all(
                abs(
                    row["projected_net_after_estimated_cost_pct"]
                    - row["stress_adjusted_net_pct"]
                    - 0.25
                )
                < 1e-12
                for row in rows
            )
        )
        self.assertGreater(
            rows[2]["stress_adjusted_net_pct"],
            rows[0]["stress_adjusted_net_pct"],
        )

    def test_invalid_or_duplicate_horizons_rejected(self):
        invalid = ((), (24, 24), (0,), (float("nan"),), (True,))
        for horizons in invalid:
            with self.subTest(horizons=horizons), self.assertRaises(ValueError):
                evaluate_horizons(
                    "BTC-USDT-SWAP",
                    self.current,
                    self.history,
                    horizons,
                    now_ms=self.now_ms,
                )

    def test_missing_future_schedule_fails_closed_for_all_horizons(self):
        rows = evaluate_horizons(
            "BTC-USDT-SWAP",
            {"fundingRate": "0.003"},
            self.history,
            now_ms=self.now_ms,
        )
        self.assertTrue(all(row["status"] == "NO_TRADE" for row in rows))
        self.assertEqual(
            [row["projected_settlements"] for row in rows], [0, 0, 0]
        )

    def test_basis_stress_blocks_marginal_candidate(self):
        low_rate_history = [
            {**row, "realizedRate": "0.00003"} for row in self.history
        ]
        low_rate_current = {**self.current, "fundingRate": "0.00003"}
        rows = evaluate_horizons(
            "BTC-USDT-SWAP",
            low_rate_current,
            low_rate_history,
            horizons_hours=(24,),
            fee_rate_per_fill=0.00001,
            slippage_per_fill=0.00001,
            basis_stress_bps=25,
            now_ms=self.now_ms,
        )
        self.assertGreater(
            rows[0]["projected_net_after_estimated_cost_pct"], 0
        )
        self.assertLess(rows[0]["stress_adjusted_net_pct"], 0)
        self.assertEqual(rows[0]["status"], "NO_TRADE")
        self.assertFalse(
            rows[0]["checks"]["positive_after_fees_slippage_and_basis_stress"]
        )


if __name__ == "__main__":
    unittest.main()
