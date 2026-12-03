import unittest
from live_trading_gate import evaluate_live_gate, REQUIRED_FLAGS

def evidence_ok():
    e = {"completed_paper_days": 30, "trades_per_strategy": {"SPOT_TREND": 30, "FUTURES_TREND": 30, "MEAN_REVERSION": 30},
         "stress_net_return_pct": 2.0, "stress_profit_factor": 1.25, "max_drawdown_pct": 4.0,
         "risk_limits": {"risk_per_trade_pct": 0.25, "position_notional_pct": 10, "leverage": 1,
                         "max_open_positions": 2, "daily_loss_stop_pct": 1, "weekly_loss_stop_pct": 3}}
    e.update({flag: True for flag in REQUIRED_FLAGS})
    return e

def runtime_ok():
    return {"live_trading_enabled": True, "explicit_operator_approval": True,
            "withdrawals_enabled": False, "production_release_approved": True}

class LiveGateTests(unittest.TestCase):
    def test_default_denies(self):
        r = evaluate_live_gate(evidence_ok())
        self.assertFalse(r["authorized"])
        self.assertIn("LIVE_TRADING_SWITCH_OFF", r["failures"])
    def test_pass_is_only_evidence_gate_not_execution(self):
        r = evaluate_live_gate(evidence_ok(), runtime_ok())
        self.assertTrue(r["authorized"])
        self.assertFalse(r["execution_enabled"])
        self.assertEqual(r["orders_submitted"], 0)
    def test_negative_stress_denied(self):
        e = evidence_ok(); e["stress_net_return_pct"] = -0.1
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_failed_kill_switch_test_denied(self):
        e = evidence_ok(); e["emergency_stop_test_passed"] = False
        r = evaluate_live_gate(e, runtime_ok())
        self.assertIn("EVIDENCE_NOT_PASSED:emergency_stop_test_passed", r["failures"])
    def test_withdrawals_must_stay_disabled(self):
        rt = runtime_ok(); rt["withdrawals_enabled"] = True
        r = evaluate_live_gate(evidence_ok(), rt)
        self.assertIn("WITHDRAWALS_MUST_REMAIN_DISABLED", r["failures"])
    def test_each_strategy_needs_30_trades(self):
        e = evidence_ok(); e["trades_per_strategy"]["MEAN_REVERSION"] = 29
        r = evaluate_live_gate(e, runtime_ok())
        self.assertIn("INSUFFICIENT_TRADES:MEAN_REVERSION", r["failures"])
    def test_leverage_cannot_exceed_one(self):
        e = evidence_ok(); e["risk_limits"]["leverage"] = 2
        r = evaluate_live_gate(e, runtime_ok())
        self.assertIn("RISK_LIMIT_EXCEEDED:leverage", r["failures"])

if __name__ == "__main__": unittest.main()