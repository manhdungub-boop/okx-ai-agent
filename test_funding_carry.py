import unittest

from funding_carry import evaluate_funding_carry


def history(rate, count=12, interval_ms=8 * 60 * 60 * 1000):
    base = 1_700_000_000_000
    return [
        {"fundingTime": str(base + i * interval_ms), "realizedRate": str(rate)}
        for i in range(count)
    ]


def scheduled_current(now_ms, rate="0.003", interval_hours=8, next_in_hours=1):
    next_time = now_ms + next_in_hours * 60 * 60 * 1000
    current_time = next_time - interval_hours * 60 * 60 * 1000
    return {
        "fundingRate": rate,
        "fundingTime": str(current_time),
        "nextFundingTime": str(next_time),
    }


class FundingCarryTests(unittest.TestCase):
    def setUp(self):
        self.now_ms = 1_800_000_000_000

    def test_positive_stable_funding_uses_actual_future_settlements(self):
        current = scheduled_current(self.now_ms)
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", current, history(0.003),
            holding_hours=24, now_ms=self.now_ms,
        )
        self.assertEqual(result["strategy"], "LONG_SPOT_SHORT_USDT_SWAP")
        self.assertEqual(result["status"], "PAPER_WATCH_CANDIDATE")
        self.assertEqual(result["assumptions"]["projected_settlements"], 3)
        self.assertEqual(result["assumptions"]["settlement_schedule_source"],
                         "OKX fundingTime/nextFundingTime")
        self.assertFalse(result["execution_enabled"])

    def test_one_hour_live_interval_counts_only_settlements_in_horizon(self):
        current = scheduled_current(self.now_ms, interval_hours=1, next_in_hours=1)
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", current, history(0.003, interval_ms=60 * 60 * 1000),
            holding_hours=6, now_ms=self.now_ms,
        )
        self.assertEqual(result["estimated_funding_interval_hours"], 1)
        self.assertEqual(result["assumptions"]["projected_settlements"], 5)

    def test_negative_current_funding_is_no_trade(self):
        current = scheduled_current(self.now_ms, rate="-0.001")
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", current, history(0.003), now_ms=self.now_ms
        )
        self.assertEqual(result["status"], "NO_TRADE")

    def test_stale_next_funding_time_fails_closed(self):
        current = scheduled_current(self.now_ms - 48 * 60 * 60 * 1000)
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", current, history(0.003), now_ms=self.now_ms
        )
        self.assertEqual(result["status"], "NO_TRADE")
        self.assertFalse(result["checks"]["future_funding_schedule_valid"])
        self.assertEqual(result["assumptions"]["projected_settlements"], 0)

    def test_missing_live_schedule_fails_closed(self):
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", {"fundingRate": "0.003"}, history(0.003),
            now_ms=self.now_ms,
        )
        self.assertEqual(result["status"], "NO_TRADE")
        self.assertEqual(result["assumptions"]["projected_settlements"], 0)

    def test_unstable_history_is_rejected(self):
        rows = history(0.001, 12)
        rows[0]["realizedRate"] = "-0.01"
        rows[1]["realizedRate"] = "-0.01"
        rows[2]["realizedRate"] = "-0.01"
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", scheduled_current(self.now_ms), rows,
            now_ms=self.now_ms,
        )
        self.assertEqual(result["status"], "NO_TRADE")

    def test_high_costs_make_trade_unattractive(self):
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", scheduled_current(self.now_ms), history(0.001),
            fee_rate_per_fill=0.01, slippage_per_fill=0.005,
            now_ms=self.now_ms,
        )
        self.assertEqual(result["status"], "NO_TRADE")
        self.assertLess(result["projected_net_after_estimated_cost_pct"], 0)

    def test_insufficient_history_rejected(self):
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", scheduled_current(self.now_ms), history(0.01, 5),
            now_ms=self.now_ms,
        )
        self.assertEqual(result["status"], "NO_TRADE")

    def test_invalid_holding_horizon_rejected(self):
        with self.assertRaises(ValueError):
            evaluate_funding_carry(
                "BTC-USDT-SWAP", scheduled_current(self.now_ms), history(0.003),
                holding_hours=0, now_ms=self.now_ms,
            )


if __name__ == "__main__":
    unittest.main()
