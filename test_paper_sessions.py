import unittest
from datetime import datetime, timezone, timedelta

from paper_sessions import paper_session_gate, record_completed_session


class PaperSessionTests(unittest.TestCase):
    def test_records_only_complete_scan(self):
        ledger = {"cash_usdt": 900.0, "positions": {}}
        recorded = record_completed_session(
            ledger,
            universe_size=65,
            expected_markets=10,
            scanned_markets=9,
            failed_markets=1,
            signal_count=4,
            now=datetime(2026, 12, 3, 6, tzinfo=timezone.utc),
        )
        self.assertFalse(recorded)
        self.assertEqual(ledger.get("paper_sessions", []), [])

    def test_partial_universe_batch_never_counts_as_completed_session(self):
        ledger = {"cash_usdt": 729.0, "positions": {}}
        recorded = record_completed_session(
            ledger,
            universe_size=75,
            expected_markets=5,
            scanned_markets=5,
            failed_markets=0,
            signal_count=0,
            now=datetime(2026, 12, 6, 16, tzinfo=timezone.utc),
        )
        self.assertFalse(recorded)
        self.assertEqual(ledger.get("paper_sessions", []), [])
        self.assertEqual(paper_session_gate(ledger)["completed_sessions"], 0)

    def test_counts_at_most_one_session_per_utc_day(self):
        ledger = {"cash_usdt": 900.0, "positions": {"BTC-USDT": {}}}
        first = record_completed_session(
            ledger, universe_size=10, expected_markets=10, scanned_markets=10,
            failed_markets=0, signal_count=7,
            now=datetime(2026, 12, 3, 6, tzinfo=timezone.utc),
        )
        duplicate = record_completed_session(
            ledger, universe_size=10, expected_markets=10, scanned_markets=10,
            failed_markets=0, signal_count=8,
            now=datetime(2026, 12, 3, 22, tzinfo=timezone.utc),
        )
        self.assertTrue(first)
        self.assertFalse(duplicate)
        self.assertEqual(len(ledger["paper_sessions"]), 1)
        self.assertEqual(ledger["paper_sessions"][0]["signals_recorded"], 7)

    def test_utc_date_is_used_for_deduplication(self):
        ledger = {}
        local_plus_7 = timezone(timedelta(hours=7))
        first = record_completed_session(
            ledger, universe_size=1, expected_markets=1, scanned_markets=1,
            failed_markets=0, signal_count=1,
            now=datetime(2026, 12, 3, 1, tzinfo=local_plus_7),
        )
        second = record_completed_session(
            ledger, universe_size=1, expected_markets=1, scanned_markets=1,
            failed_markets=0, signal_count=1,
            now=datetime(2026, 12, 2, 18, tzinfo=timezone.utc),
        )
        self.assertTrue(first)
        self.assertFalse(second)
        self.assertEqual(ledger["paper_sessions"][0]["session_date"], "2026-12-02")

    def test_gate_requires_30_distinct_completed_dates(self):
        ledger = {"paper_sessions": [
            {
                "session_date": f"2026-11-{day:02d}",
                "status": "completed",
                "universe_size": 1,
                "expected_markets": 1,
                "scanned_markets": 1,
                "failed_markets": 0,
            }
            for day in range(1, 30)
        ]}
        ledger["paper_sessions"].append({
            "session_date": "2026-11-29", "status": "completed",
            "universe_size": 1, "expected_markets": 1,
            "scanned_markets": 1, "failed_markets": 0,
        })
        gate = paper_session_gate(ledger)
        self.assertEqual(gate["completed_sessions"], 29)
        self.assertEqual(gate["remaining_sessions"], 1)
        self.assertFalse(gate["ready"])
        ledger["paper_sessions"].append({
            "session_date": "2026-11-30", "status": "completed",
            "universe_size": 1, "expected_markets": 1,
            "scanned_markets": 1, "failed_markets": 0,
        })
        self.assertTrue(paper_session_gate(ledger)["ready"])

    def test_gate_ignores_incomplete_or_unverified_legacy_entries(self):
        ledger = {"paper_sessions": [
            {"session_date": "2026-12-01", "status": "partial"},
            {"session_date": "2026-12-02", "status": "completed"},
            {"session_date": None, "status": "completed"},
            {
                "session_date": "2026-12-03", "status": "completed",
                "universe_size": 75, "expected_markets": 75,
                "scanned_markets": 74, "failed_markets": 1,
            },
            {
                "session_date": "2026-12-04", "status": "completed",
                "universe_size": 75, "expected_markets": 5,
                "scanned_markets": 5, "failed_markets": 0,
            },
            {
                "session_date": "2026-12-05", "status": "completed",
                "universe_size": 75, "expected_markets": 75,
                "scanned_markets": 75, "failed_markets": 0,
            },
        ]}
        self.assertEqual(paper_session_gate(ledger)["completed_sessions"], 1)

    def test_legacy_partial_session_does_not_block_valid_full_scan_same_day(self):
        ledger = {"paper_sessions": [{
            "session_date": "2026-12-06", "status": "completed",
            "universe_size": 75, "expected_markets": 5,
            "scanned_markets": 5, "failed_markets": 0,
        }]}
        self.assertEqual(paper_session_gate(ledger)["completed_sessions"], 0)
        recorded = record_completed_session(
            ledger,
            universe_size=75,
            expected_markets=75,
            scanned_markets=75,
            failed_markets=0,
            signal_count=75,
            now=datetime(2026, 12, 6, 17, tzinfo=timezone.utc),
        )
        self.assertTrue(recorded)
        self.assertEqual(paper_session_gate(ledger)["completed_sessions"], 1)

    def test_requires_timezone_aware_timestamp(self):
        with self.assertRaises(ValueError):
            record_completed_session(
                {}, universe_size=1, expected_markets=1, scanned_markets=1,
                failed_markets=0, signal_count=0, now=datetime(2026, 12, 3),
            )


if __name__ == "__main__":
    unittest.main()
