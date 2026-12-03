import unittest
from datetime import datetime, timezone

from funding_agent import (
    build_candidate,
    linear_swap_notional_per_contract,
    settlement_interval_hours,
    spread_bps,
)


def fixtures():
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    swap = {
        "instId": "BTC-USDT-SWAP", "state": "live", "settleCcy": "USDT",
        "ctType": "linear", "ctVal": "0.01", "ctMult": "1",
        "ctValCcy": "BTC", "baseCcy": "BTC",
    }
    spot = {"instId": "BTC-USDT", "state": "live"}
    funding = {
        "method": "current_period",
        "fundingRate": "0.002",
        "fundingTime": str(now_ms + 8 * 60 * 60 * 1000),
        "nextFundingTime": str(now_ms + 16 * 60 * 60 * 1000),
    }
    swap_ticker = {"last": "100000", "bidPx": "99999", "askPx": "100001", "volCcy24h": "1000"}
    spot_ticker = {"last": "100000", "bidPx": "99999", "askPx": "100001", "volCcy24h": "1000000"}
    return swap, spot, funding, swap_ticker, spot_ticker


class FundingAgentTests(unittest.TestCase):
    def test_settlement_interval_uses_exchange_timestamps(self):
        self.assertEqual(settlement_interval_hours("1000", str(1000 + 4 * 3600000)), 4.0)

    def test_invalid_or_nonpositive_funding_interval_rejected(self):
        self.assertIsNone(settlement_interval_hours("2000", "1000"))
        self.assertIsNone(settlement_interval_hours("bad", "3000"))
        self.assertIsNone(settlement_interval_hours("1000", str(1000 + 25 * 3600000)))

    def test_linear_contract_notional_from_base_currency_face_value(self):
        swap, *_ = fixtures()
        self.assertAlmostEqual(linear_swap_notional_per_contract(swap, 100000), 1000.0)

    def test_unknown_or_inverse_contract_metadata_fails_closed(self):
        swap, *_ = fixtures()
        swap["ctType"] = "inverse"
        self.assertIsNone(linear_swap_notional_per_contract(swap, 100000))
        swap["ctType"] = "linear"
        swap["ctValCcy"] = "UNKNOWN"
        self.assertIsNone(linear_swap_notional_per_contract(swap, 100000))

    def test_spread_calculation(self):
        self.assertAlmostEqual(spread_bps(99.0, 101.0), 200.0)

    def test_positive_funding_pair_is_candidate_and_never_order(self):
        args = fixtures()
        candidate, reason = build_candidate(*args, fee_rate=0.00005, slippage_rate=0.00005, basis_buffer_bps=1.0)
        self.assertIsNone(reason)
        self.assertIsNotNone(candidate)
        self.assertEqual(candidate["strategy"], "LONG_SPOT_SHORT_LINEAR_USDT_SWAP")
        self.assertEqual(candidate["mode"], "PAPER_CANDIDATE_ONLY")
        self.assertFalse(candidate["ordersEnabled"])

    def test_next_period_rate_is_paired_with_next_funding_time(self):
        args = list(fixtures())
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        args[2] = dict(
            args[2],
            method="next_period",
            fundingRate="0.0001",
            nextFundingRate="0.0008",
            fundingTime=str(now_ms + 4 * 60 * 60 * 1000),
            nextFundingTime=str(now_ms + 8 * 60 * 60 * 1000),
        )
        candidate, reason = build_candidate(
            *args, fee_rate=0.00001, slippage_rate=0.00001,
            basis_buffer_bps=0.1,
        )
        self.assertIsNone(reason)
        self.assertEqual(candidate["fundingRateField"], "nextFundingRate")
        self.assertEqual(candidate["fundingRate"], 0.0008)
        self.assertEqual(candidate["fundingMethod"], "next_period")
        self.assertEqual(candidate["settlementTime"], args[2]["nextFundingTime"])

    def test_current_rate_uses_current_funding_time_when_next_estimate_missing(self):
        args = list(fixtures())
        args[2].pop("nextFundingRate", None)
        candidate, reason = build_candidate(
            *args, fee_rate=0.00001, slippage_rate=0.00001,
            basis_buffer_bps=0.1,
        )
        self.assertIsNone(reason)
        self.assertEqual(candidate["fundingRateField"], "fundingRate")
        self.assertEqual(candidate["fundingRate"], 0.002)
        self.assertEqual(candidate["settlementTime"], args[2]["fundingTime"])

    def test_stale_current_and_missing_next_rate_rejected(self):
        args = list(fixtures())
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        args[2] = dict(
            args[2],
            fundingTime=str(now_ms - 1000),
            nextFundingTime=str(now_ms + 8 * 60 * 60 * 1000),
        )
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "stale_funding_timestamp")

    def test_unknown_funding_method_fails_closed(self):
        args = list(fixtures())
        args[2]["method"] = "unexpected"
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "unknown_funding_method")

    def test_negative_funding_rejected_for_v1(self):
        args = list(fixtures())
        args[2] = dict(args[2], fundingRate="-0.002")
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "funding_not_positive")

    def test_missing_funding_data_rejected(self):
        args = list(fixtures())
        args[2] = {"method": "current_period", "fundingRate": "0.0005"}
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "missing_period_rate_or_timestamp")

    def test_wide_spread_rejected(self):
        args = list(fixtures())
        args[3] = dict(args[3], bidPx="99000", askPx="101000")
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "spread_above_limit")

    def test_nonpositive_or_inverted_market_rejected(self):
        args = list(fixtures())
        args[4] = dict(args[4], bidPx="0")
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "invalid_bid_ask")

    def test_excessive_mark_spot_basis_rejected(self):
        args = fixtures()
        candidate, reason = build_candidate(
            *args, mark_price=100500.0, max_basis_bps=30.0,
            fee_rate=0.00005, slippage_rate=0.00005,
        )
        self.assertIsNone(candidate)
        self.assertEqual(reason, "basis_above_limit")

    def test_low_24h_quote_volume_rejected(self):
        args = list(fixtures())
        args[4] = dict(args[4], volCcy24h="1")
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "quote_volume_below_limit")

    def test_spot_quote_volume_is_not_multiplied_by_price(self):
        args = list(fixtures())
        args[4] = dict(args[4], volCcy24h="1000")
        candidate, reason = build_candidate(
            *args, fee_rate=0.00001, slippage_rate=0.00001,
            basis_buffer_bps=0.1, min_quote_volume_usdt=1_000_000,
        )
        self.assertIsNone(candidate)
        self.assertEqual(reason, "quote_volume_below_limit")

    def test_unmatched_spot_pair_rejected(self):
        args = list(fixtures())
        args[1] = {"instId": "ETH-USDT", "state": "live"}
        candidate, reason = build_candidate(*args)
        self.assertIsNone(candidate)
        self.assertEqual(reason, "no_eligible_spot_pair")

    def test_candidate_estimate_includes_costs_and_buffer(self):
        args = fixtures()
        candidate, _ = build_candidate(*args, fee_rate=0.00005, slippage_rate=0.00005, basis_buffer_bps=1.0)
        self.assertLess(
            candidate["estimatedNetBps"],
            candidate["fundingBps"],
        )
        self.assertEqual(candidate["ordersEnabled"], False)


if __name__ == "__main__":
    unittest.main()
