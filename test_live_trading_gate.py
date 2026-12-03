import unittest
from live_trading_gate import evaluate_live_gate, REQUIRED_FLAGS

def evidence_ok():
    e = {"completed_paper_days": 30, "trades_per_strategy": {"SPOT_TREND": 30, "FUTURES_TREND": 30, "MEAN_REVERSION": 30},
         "stress_net_return_pct": 2.0, "stress_profit_factor": 1.25, "max_drawdown_pct": 4.0,
         "risk_limits": {"risk_per_trade_pct": 0.25, "position_notional_pct": 10, "leverage": 1, "max_open_positions": 2, "daily_loss_stop_pct": 1, "weekly_loss_stop_pct": 3}}
    e.update({flag: True for flag in REQUIRED_FLAGS})
    return e

def runtime_ok():
    return {"live_trading_enabled": True, "explicit_operator_approval": True, "withdrawals_enabled": False, "production_release_approved": True}

class LiveGateTests(unittest.TestCase):
    def test_default_denies(self):
        r = evaluate_live_gate(evidence_ok())
        self.assertFalse(r["authorized"])
        self.assertIn("LIVE_TRADING_SWITCH_OFF", r["failures"])
    def test_pass_is_evidence_only(self):
        r = evaluate_live_gate(evidence_ok(), runtime_ok())
        self.assertTrue(r["authorized"])
        self.assertTrue(r["evidence_gate_passed"])
        self.assertEqual(r["decision"], "EVIDENCE_GATE_PASSED_NO_EXECUTION")
        self.assertFalse(r["execution_enabled"])
        self.assertEqual(r["orders_submitted"], 0)
    def test_negative_stress_denied(self):
        e=evidence_ok(); e["stress_net_return_pct"]=-0.1
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_failed_emergency_stop_denied(self):
        e=evidence_ok(); e["emergency_stop_test_passed"]=False
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_withdrawals_must_stay_disabled(self):
        r=runtime_ok(); r["withdrawals_enabled"]=True
        self.assertIn("WITHDRAWALS_MUST_REMAIN_DISABLED", evaluate_live_gate(evidence_ok(), r)["failures"])
    def test_missing_strategy_rejected(self):
        e=evidence_ok(); del e["trades_per_strategy"]["MEAN_REVERSION"]
        r=evaluate_live_gate(e, runtime_ok())
        self.assertFalse(r["authorized"])
        self.assertIn("STRATEGY_SET_MISMATCH", r["failures"])
    def test_unexpected_strategy_rejected(self):
        e=evidence_ok(); e["trades_per_strategy"]["UNKNOWN_STRATEGY"]=30
        r=evaluate_live_gate(e, runtime_ok())
        self.assertFalse(r["authorized"])
        self.assertIn("STRATEGY_SET_MISMATCH", r["failures"])
    def test_each_strategy_needs_minimum_trades(self):
        e=evidence_ok(); e["trades_per_strategy"]["MEAN_REVERSION"]=29
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_leverage_ceiling(self):
        e=evidence_ok(); e["risk_limits"]["leverage"]=2
        self.assertIn("RISK_LIMIT_EXCEEDED:leverage", evaluate_live_gate(e, runtime_ok())["failures"])
    def test_boolean_drawdown_rejected(self):
        e=evidence_ok(); e["max_drawdown_pct"]=False
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_boolean_leverage_rejected(self):
        e=evidence_ok(); e["risk_limits"]["leverage"]=True
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_boolean_days_rejected(self):
        e=evidence_ok(); e["completed_paper_days"]=True
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_boolean_trade_count_rejected(self):
        e=evidence_ok(); e["trades_per_strategy"]["SPOT_TREND"]=True
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_float_day_count_rejected_without_truncation(self):
        e=evidence_ok(); e["completed_paper_days"]=30.9
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_non_dict_risk_limits_fail_closed(self):
        e=evidence_ok(); e["risk_limits"]=None
        self.assertFalse(evaluate_live_gate(e, runtime_ok())["authorized"])
    def test_policy_cannot_lower_minimum_profit_factor(self):
        r=evaluate_live_gate(evidence_ok(), runtime_ok(), {"minimum_profit_factor": 0.5})
        self.assertFalse(r["authorized"]); self.assertIn("UNSAFE_POLICY_OVERRIDE:minimum_profit_factor", r["failures"])
    def test_policy_cannot_lower_minimum_days(self):
        r=evaluate_live_gate(evidence_ok(), runtime_ok(), {"minimum_paper_days": -1})
        self.assertFalse(r["authorized"]); self.assertIn("INVALID_POLICY_VALUE:minimum_paper_days", r["failures"])
    def test_policy_cannot_raise_risk_ceiling(self):
        r=evaluate_live_gate(evidence_ok(), runtime_ok(), {"maximum_leverage": 10})
        self.assertFalse(r["authorized"]); self.assertIn("UNSAFE_POLICY_OVERRIDE:maximum_leverage", r["failures"])
    def test_unknown_policy_key_rejected(self):
        r=evaluate_live_gate(evidence_ok(), runtime_ok(), {"skip_checks": True})
        self.assertFalse(r["authorized"]); self.assertIn("UNKNOWN_POLICY_KEYS", r["failures"])
    def test_unknown_risk_limit_key_rejected(self):
        e=evidence_ok(); e["risk_limits"]["unbounded_notional_pct"]=1000
        r=evaluate_live_gate(e, runtime_ok())
        self.assertFalse(r["authorized"])
        self.assertIn("UNKNOWN_RISK_LIMIT_KEYS", r["failures"])

if __name__ == "__main__":
    unittest.main()
