import json
import tempfile
import unittest
from pathlib import Path

from funding_paper_ledger import (
    LedgerError,
    apply_funding_event,
    close_position,
    empty_state,
    load_state,
    open_position,
    save_state_atomic,
)


def candidate():
    return {
        "instId": "BTC-USDT-SWAP",
        "spotInstId": "BTC-USDT",
        "strategy": "LONG_SPOT_SHORT_LINEAR_USDT_SWAP",
        "spotAsk": 100000.0,
        "swapBid": 100010.0,
        "swapMarkReference": 100000.0,
        "contractNotionalPerContractUSDT": 1000.0,
        "ordersEnabled": False,
    }


def opened_state():
    state = empty_state()
    open_position(
        state, candidate(), position_id="paper-001", contracts=0.1,
        base_quantity=0.001, notional_usdt=100.0,
        fee_rate=0.0005, slippage_rate=0.0002,
        opened_at="2026-12-03T00:00:00+00:00",
    )
    return state


class FundingPaperLedgerTests(unittest.TestCase):
    def test_new_state_is_explicitly_paper_only(self):
        state = empty_state()
        self.assertEqual(state["mode"], "PAPER_ONLY")
        self.assertFalse(state["ordersEnabled"])

    def test_open_records_both_legs_without_orders(self):
        state = opened_state()
        position = state["positions"]["paper-001"]
        self.assertEqual(position["status"], "OPEN")
        self.assertGreater(position["spotEntryFill"], 100000)
        self.assertLess(position["swapEntryFill"], 100010)
        self.assertFalse(position["ordersEnabled"])

    def test_open_rejects_unsupported_strategy(self):
        state = empty_state()
        with self.assertRaises(LedgerError):
            open_position(
                state, {"strategy": "SHORT_SPOT"}, position_id="x",
                contracts=1, base_quantity=1, notional_usdt=100,
                fee_rate=0.001, slippage_rate=0.001,
                opened_at="2026-12-03T00:00:00+00:00",
            )

    def test_open_rejects_duplicate_position_id(self):
        state = opened_state()
        with self.assertRaises(LedgerError):
            open_position(
                state, candidate(), position_id="paper-001", contracts=0.1,
                base_quantity=0.001, notional_usdt=100,
                fee_rate=0.0005, slippage_rate=0.0002,
                opened_at="2026-12-03T01:00:00+00:00",
            )

    def test_positive_funding_is_received_by_swap_short(self):
        state = opened_state()
        result = apply_funding_event(
            state, "paper-001", funding_rate=0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        self.assertTrue(result["applied"])
        self.assertAlmostEqual(result["amountUSDT"], 0.1)
        self.assertAlmostEqual(state["positions"]["paper-001"]["fundingReceivedUSDT"], 0.1)

    def test_negative_funding_is_paid_by_swap_short(self):
        state = opened_state()
        result = apply_funding_event(
            state, "paper-001", funding_rate=-0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        self.assertAlmostEqual(result["amountUSDT"], -0.1)

    def test_duplicate_settlement_is_idempotent(self):
        state = opened_state()
        args = dict(funding_rate=0.001, funding_time="2026-12-03T08:00:00+00:00", mark_price=100000)
        first = apply_funding_event(state, "paper-001", **args)
        second = apply_funding_event(state, "paper-001", **args)
        self.assertTrue(first["applied"])
        self.assertTrue(second["duplicate"])
        self.assertAlmostEqual(state["positions"]["paper-001"]["fundingReceivedUSDT"], 0.1)
        self.assertEqual(len(state["settlementEventIds"]), 1)

    def test_same_settlement_is_applied_once_per_position(self):
        state = opened_state()
        open_position(
            state, candidate(), position_id="paper-002", contracts=0.1,
            base_quantity=0.001, notional_usdt=100.0,
            fee_rate=0.0005, slippage_rate=0.0002,
            opened_at="2026-12-03T00:00:00+00:00",
        )
        args = dict(funding_rate=0.001, funding_time="2026-12-03T08:00:00+00:00", mark_price=100000)
        first = apply_funding_event(state, "paper-001", **args)
        second = apply_funding_event(state, "paper-002", **args)
        self.assertTrue(first["applied"])
        self.assertTrue(second["applied"])
        self.assertAlmostEqual(state["positions"]["paper-001"]["fundingReceivedUSDT"], 0.1)
        self.assertAlmostEqual(state["positions"]["paper-002"]["fundingReceivedUSDT"], 0.1)
        self.assertEqual(len(state["settlementEventIds"]), 2)
    def test_settlement_before_entry_rejected(self):
        state = opened_state()
        with self.assertRaises(LedgerError):
            apply_funding_event(
                state, "paper-001", funding_rate=0.001,
                funding_time="2026-12-02T23:00:00+00:00", mark_price=100000,
            )

    def test_close_realizes_two_leg_pnl_funding_and_fees(self):
        state = opened_state()
        apply_funding_event(
            state, "paper-001", funding_rate=0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        trade = close_position(
            state, "paper-001", spot_exit_bid=100100,
            swap_exit_ask=99900, closed_at="2026-12-03T09:00:00+00:00",
        )
        self.assertEqual(state["positions"]["paper-001"]["status"], "CLOSED")
        self.assertAlmostEqual(trade["spotPricePnlUSDT"] + trade["swapPricePnlUSDT"], 0.13, places=3)
        self.assertAlmostEqual(trade["fundingReceivedUSDT"], 0.1)
        self.assertGreater(trade["feesUSDT"], 0)
        self.assertFalse(trade["ordersEnabled"])

    def test_close_cannot_be_applied_twice(self):
        state = opened_state()
        close_position(
            state, "paper-001", spot_exit_bid=100000,
            swap_exit_ask=100010, closed_at="2026-12-03T01:00:00+00:00",
        )
        with self.assertRaises(LedgerError):
            close_position(
                state, "paper-001", spot_exit_bid=100000,
                swap_exit_ask=100010, closed_at="2026-12-03T02:00:00+00:00",
            )

    def test_atomic_save_and_load_round_trip(self):
        state = opened_state()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "funding_ledger.json"
            save_state_atomic(state, path)
            loaded = load_state(path)
            self.assertEqual(loaded["positions"]["paper-001"]["status"], "OPEN")
            self.assertFalse(loaded["ordersEnabled"])

    def test_non_paper_state_cannot_be_persisted(self):
        state = empty_state()
        state["ordersEnabled"] = True
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(LedgerError):
                save_state_atomic(state, Path(directory) / "ledger.json")


    def test_close_rejects_funding_settlement_after_close_time(self):
        state = opened_state()
        apply_funding_event(
            state, "paper-001", funding_rate=0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        with self.assertRaises(LedgerError):
            close_position(
                state, "paper-001", spot_exit_bid=100000,
                swap_exit_ask=100010, closed_at="2026-12-03T07:00:00+00:00",
            )
        self.assertEqual(state["positions"]["paper-001"]["status"], "OPEN")


    def test_load_accepts_reconciled_closed_trade_and_funding(self):
        state = opened_state()
        apply_funding_event(
            state, "paper-001", funding_rate=0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        close_position(
            state, "paper-001", spot_exit_bid=100100,
            swap_exit_ask=99900, closed_at="2026-12-03T09:00:00+00:00",
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            save_state_atomic(state, path)
            loaded = load_state(path)
            self.assertEqual(loaded["positions"]["paper-001"]["status"], "CLOSED")
            self.assertEqual(len(loaded["closedTrades"]), 1)

    def test_load_rejects_invalid_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text("{not-json", encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)

    def test_load_rejects_funding_total_mismatch(self):
        state = opened_state()
        state["positions"]["paper-001"]["fundingReceivedUSDT"] = 1.0
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps(state), encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)

    def test_load_rejects_orphan_settlement_index_entry(self):
        state = opened_state()
        state["settlementEventIds"].append("orphan-event")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps(state), encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)

    def test_load_rejects_closed_trade_pnl_mismatch(self):
        state = opened_state()
        close_position(
            state, "paper-001", spot_exit_bid=100000,
            swap_exit_ask=100010, closed_at="2026-12-03T01:00:00+00:00",
        )
        state["closedTrades"][0]["netPnlUSDT"] += 1.0
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps(state), encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)


    def test_load_rejects_funding_amount_changed_with_reconciled_total(self):
        state = opened_state()
        apply_funding_event(
            state, "paper-001", funding_rate=0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        position = state["positions"]["paper-001"]
        position["fundingEvents"][0]["amountUSDT"] = 0.2
        position["fundingReceivedUSDT"] = 0.2
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps(state), encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)

    def test_load_rejects_settlement_after_closed_at(self):
        state = opened_state()
        apply_funding_event(
            state, "paper-001", funding_rate=0.001,
            funding_time="2026-12-03T08:00:00+00:00", mark_price=100000,
        )
        close_position(
            state, "paper-001", spot_exit_bid=100100,
            swap_exit_ask=99900, closed_at="2026-12-03T08:30:00+00:00",
        )
        state["positions"]["paper-001"]["closedAt"] = "2026-12-03T07:00:00+00:00"
        state["closedTrades"][0]["closedAt"] = "2026-12-03T07:00:00+00:00"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps(state), encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)

    def test_load_rejects_pnl_changed_in_both_position_and_trade(self):
        state = opened_state()
        close_position(
            state, "paper-001", spot_exit_bid=100100,
            swap_exit_ask=99900, closed_at="2026-12-03T01:00:00+00:00",
        )
        state["positions"]["paper-001"]["netPnlUSDT"] += 1.0
        state["closedTrades"][0]["netPnlUSDT"] += 1.0
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps(state), encoding="utf-8")
            with self.assertRaises(LedgerError):
                load_state(path)


if __name__ == "__main__":
    unittest.main()
