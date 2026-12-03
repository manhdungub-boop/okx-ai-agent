import unittest

from funding_carry import evaluate_funding_carry


def history(rate, count=12, interval_ms=8 * 60 * 60 * 1000):
    base = 1_700_000_000_000
    return [
        {"fundingTime": str(base + i * interval_ms), "realizedRate": str(rate)}
        for i in range(count)
    ]


class FundingCarryTests(unittest.TestCase):
    def test_positive_stable_funding_can_be_watch_candidate(self):
        current = {"fundingRate": "0.002", "nextFundingTime": "1700000000000"}
        result = evaluate_funding_carry("BTC-USDT-SWAP", current, history(0.002))
        self.assertEqual(result["strategy"], "LONG_SPOT_SHORT_USDT_SWAP")
        self.assertEqual(result["status"], "PAPER_WATCH_CANDIDATE")
        self.assertFalse(result["execution_enabled"])

    def test_negative_current_funding_is_no_trade(self):
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", {"fundingRate": "-0.001"}, history(0.002)
        )
        self.assertEqual(result["status"], "NO_TRADE")

    def test_unstable_history_is_rejected(self):
        rows = history(0.001, 12)
        rows[0]["realizedRate"] = "-0.01"
        rows[1]["realizedRate"] = "-0.01"
        rows[2]["realizedRate"] = "-0.01"
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", {"fundingRate": "0.001"}, rows
        )
        self.assertEqual(result["status"], "NO_TRADE")

    def test_high_costs_make_trade_unattractive(self):
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", {"fundingRate": "0.001"}, history(0.001),
            fee_rate_per_fill=0.01, slippage_per_fill=0.005,
        )
        self.assertEqual(result["status"], "NO_TRADE")
        self.assertLess(result["projected_net_after_estimated_cost_pct"], 0)

    def test_insufficient_history_rejected(self):
        result = evaluate_funding_carry(
            "BTC-USDT-SWAP", {"fundingRate": "0.01"}, history(0.01, 5)
        )
        self.assertEqual(result["status"], "NO_TRADE")


if __name__ == "__main__":
    unittest.main()
