import unittest
from datetime import datetime, timezone
from live_trading_gate import evaluate_live_gate, REQUIRED_PROOFS


def provenance(label="test"):
    return {"source": "test-fixture", "observed_at": "2026-12-04T00:00:00Z",
            "reference": label, "sha256": "a" * 64}


def evidence_ok():
    return {
        "completed_paper_days": 30,
        "trades_per_strategy": {"SPOT_TREND": 30, "FUTURES_TREND": 30, "MEAN_REVERSION": 30},
        "stress_net_return_pct": 2.0,
        "stress_profit_factor": 1.25,
        "max_drawdown_pct": 4.0,
        "provenance": provenance("complete-evidence-snapshot"),
        "proofs": {name: provenance(name) for name in REQUIRED_PROOFS},
    }


def runtime_ok():
    return {
        "live_trading_enabled": True,
        "explicit_operator_approval": True,
        "withdrawals_enabled": False,
        "production_release_approved": True,
        "risk_enforcement_attestation": provenance("runtime-risk-enforcement"),
    }


def verify_evidence(evidence):
    return evidence.get("provenance", {}).get("reference") == "complete-evidence-snapshot"


def verify_runtime(attestation, ceilings):
    return (attestation.get("reference") == "runtime-risk-enforcement"
            and ceilings["leverage"] <= 1.0)


def evaluate(evidence=None, runtime=None, policy=None, **kwargs):
    return evaluate_live_gate(
        evidence if evidence is not None else evidence_ok(),
        runtime if runtime is not None else runtime_ok(),
        policy,
        evidence_verifier=kwargs.pop("evidence_verifier", verify_evidence),
        runtime_verifier=kwargs.pop("runtime_verifier", verify_runtime),
        **kwargs,
    )


class LiveGateTests(unittest.TestCase):
    def test_default_denies_and_never_authorizes(self):
        result = evaluate_live_gate(evidence_ok())
        self.assertFalse(result["evidence_gate_passed"])
        self.assertNotIn("authorized", result)
        self.assertIn("TRUSTED_EVIDENCE_VERIFIER_MISSING", result["failures"])

    def test_valid_evidence_is_still_no_execution(self):
        result = evaluate()
        self.assertTrue(result["evidence_gate_passed"])
        self.assertEqual(result["decision"], "EVIDENCE_GATE_PASSED_NO_EXECUTION")
        self.assertFalse(result["execution_enabled"])
        self.assertEqual(result["orders_submitted"], 0)
        self.assertNotIn("authorized", result)

    def test_missing_evidence_verifier_denied(self):
        result = evaluate_live_gate(evidence_ok(), runtime_ok(),
                                    evidence_verifier=None, runtime_verifier=verify_runtime)
        self.assertIn("TRUSTED_EVIDENCE_VERIFIER_MISSING", result["failures"])

    def test_failed_evidence_authentication_denied(self):
        result = evaluate(evidence_verifier=lambda _: False)
        self.assertIn("EVIDENCE_AUTHENTICATION_FAILED", result["failures"])

    def test_evidence_verifier_exception_fails_closed(self):
        def broken(_):
            raise RuntimeError("verification service unavailable")
        result = evaluate(evidence_verifier=broken)
        self.assertIn("EVIDENCE_AUTHENTICATION_FAILED", result["failures"])

    def test_missing_provenance_denied(self):
        evidence = evidence_ok()
        evidence.pop("provenance")
        result = evaluate(evidence)
        self.assertIn("EVIDENCE_PROVENANCE_MISSING_OR_INVALID", result["failures"])

    def test_naive_timestamp_rejected(self):
        evidence = evidence_ok()
        evidence["provenance"]["observed_at"] = "2026-12-04T00:00:00"
        result = evaluate(evidence)
        self.assertIn("EVIDENCE_PROVENANCE_MISSING_OR_INVALID", result["failures"])

    def test_bad_digest_rejected(self):
        evidence = evidence_ok()
        evidence["proofs"][REQUIRED_PROOFS[0]]["sha256"] = "not-a-digest"
        result = evaluate(evidence)
        self.assertIn(f"PROOF_PROVENANCE_INVALID:{REQUIRED_PROOFS[0]}", result["failures"])

    def test_each_required_proof_needs_provenance(self):
        evidence = evidence_ok()
        evidence["proofs"].pop(REQUIRED_PROOFS[0])
        result = evaluate(evidence)
        self.assertIn(f"PROOF_PROVENANCE_INVALID:{REQUIRED_PROOFS[0]}", result["failures"])

    def test_negative_stress_denied(self):
        evidence = evidence_ok()
        evidence["stress_net_return_pct"] = -0.1
        self.assertFalse(evaluate(evidence)["evidence_gate_passed"])

    def test_numeric_string_rejected(self):
        evidence = evidence_ok()
        evidence["stress_profit_factor"] = "1.25"
        result = evaluate(evidence)
        self.assertIn("INVALID_OR_MISSING:stress_profit_factor", result["failures"])

    def test_boolean_number_rejected(self):
        evidence = evidence_ok()
        evidence["max_drawdown_pct"] = False
        self.assertFalse(evaluate(evidence)["evidence_gate_passed"])

    def test_boolean_days_rejected(self):
        evidence = evidence_ok()
        evidence["completed_paper_days"] = True
        self.assertFalse(evaluate(evidence)["evidence_gate_passed"])

    def test_float_day_count_rejected(self):
        evidence = evidence_ok()
        evidence["completed_paper_days"] = 30.9
        self.assertFalse(evaluate(evidence)["evidence_gate_passed"])

    def test_missing_strategy_rejected(self):
        evidence = evidence_ok()
        del evidence["trades_per_strategy"]["MEAN_REVERSION"]
        result = evaluate(evidence)
        self.assertIn("STRATEGY_SET_MISMATCH", result["failures"])

    def test_unexpected_strategy_rejected(self):
        evidence = evidence_ok()
        evidence["trades_per_strategy"]["UNKNOWN"] = 30
        result = evaluate(evidence)
        self.assertIn("STRATEGY_SET_MISMATCH", result["failures"])

    def test_each_strategy_needs_minimum_trades(self):
        evidence = evidence_ok()
        evidence["trades_per_strategy"]["MEAN_REVERSION"] = 29
        self.assertFalse(evaluate(evidence)["evidence_gate_passed"])

    def test_missing_runtime_attestation_denied(self):
        runtime = runtime_ok()
        runtime.pop("risk_enforcement_attestation")
        result = evaluate(runtime=runtime)
        self.assertIn("RUNTIME_ENFORCEMENT_ATTESTATION_MISSING_OR_INVALID", result["failures"])

    def test_missing_runtime_verifier_denied(self):
        result = evaluate_live_gate(evidence_ok(), runtime_ok(),
                                    evidence_verifier=verify_evidence, runtime_verifier=None)
        self.assertIn("TRUSTED_RUNTIME_VERIFIER_MISSING", result["failures"])

    def test_runtime_enforcement_not_verified(self):
        result = evaluate(runtime_verifier=lambda _att, _ceilings: False)
        self.assertIn("RUNTIME_ENFORCEMENT_NOT_VERIFIED", result["failures"])

    def test_runtime_verifier_exception_fails_closed(self):
        def broken(_att, _ceilings):
            raise RuntimeError("runtime verifier unavailable")
        result = evaluate(runtime_verifier=broken)
        self.assertIn("RUNTIME_ENFORCEMENT_NOT_VERIFIED", result["failures"])

    def test_withdrawals_must_stay_disabled(self):
        runtime = runtime_ok()
        runtime["withdrawals_enabled"] = True
        result = evaluate(runtime=runtime)
        self.assertIn("WITHDRAWALS_MUST_REMAIN_DISABLED", result["failures"])

    def test_policy_cannot_lower_minimum_profit_factor(self):
        result = evaluate(policy={"minimum_profit_factor": 0.5})
        self.assertIn("UNSAFE_POLICY_OVERRIDE:minimum_profit_factor", result["failures"])

    def test_policy_integer_must_be_integer(self):
        result = evaluate(policy={"minimum_paper_days": 30.0})
        self.assertIn("INVALID_POLICY_VALUE:minimum_paper_days", result["failures"])

    def test_policy_cannot_raise_risk_ceiling(self):
        result = evaluate(policy={"maximum_leverage": 10})
        self.assertIn("UNSAFE_POLICY_OVERRIDE:maximum_leverage", result["failures"])

    def test_unknown_policy_key_rejected(self):
        result = evaluate(policy={"skip_checks": True})
        self.assertIn("UNKNOWN_POLICY_KEYS", result["failures"])


if __name__ == "__main__":
    unittest.main()
