#!/usr/bin/env python3
"""Fail-closed evidence evaluator; never connects to OKX or submits orders."""
from __future__ import annotations

import hashlib
import math
from datetime import datetime
from typing import Any, Callable

DEFAULT_POLICY = {
    "minimum_paper_days": 30,
    "minimum_trades_per_strategy": 30,
    "minimum_profit_factor": 1.20,
    "maximum_drawdown_pct": 5.0,
    "maximum_risk_per_trade_pct": 0.25,
    "maximum_position_notional_pct": 10.0,
    "maximum_leverage": 1.0,
    "maximum_open_positions": 2,
    "maximum_daily_loss_pct": 1.0,
    "maximum_weekly_loss_pct": 3.0,
}
EXPECTED_STRATEGIES = {"SPOT_TREND", "FUTURES_TREND", "MEAN_REVERSION"}
REQUIRED_PROOFS = (
    "out_of_sample_positive", "all_walk_forward_windows_positive",
    "stress_test_positive_after_fees_slippage_funding_basis",
    "demo_end_to_end_passed", "market_data_health_passed",
    "funding_and_basis_data_valid", "duplicate_order_protection_passed",
    "state_recovery_test_passed", "audit_log_test_passed",
    "emergency_stop_test_passed", "position_reconciliation_passed",
    "rollback_plan_verified",
)
EvidenceVerifier = Callable[[dict[str, Any]], bool]
RuntimeVerifier = Callable[[dict[str, Any], dict[str, Any]], bool]


def _number(value: Any, name: str) -> float:
    """Accept finite JSON numbers only; reject strings and booleans."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a JSON number")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    return result


def _strict_integer(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer")
    return value


def _valid_provenance(record: Any) -> bool:
    """Check provenance shape; authenticity is delegated to a trusted verifier."""
    if not isinstance(record, dict):
        return False
    source = record.get("source")
    reference = record.get("reference")
    digest = record.get("sha256")
    observed_at = record.get("observed_at")
    if not all(isinstance(v, str) and v.strip() for v in (source, reference, digest, observed_at)):
        return False
    if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest.lower()):
        return False
    try:
        parsed = datetime.fromisoformat(observed_at.replace("Z", "+00:00"))
    except ValueError:
        return False
    return parsed.tzinfo is not None


def _validated_policy(policy: Any) -> tuple[dict[str, Any], list[str]]:
    limits = dict(DEFAULT_POLICY)
    failures: list[str] = []
    if policy is None:
        return limits, failures
    if not isinstance(policy, dict):
        return limits, ["INVALID_POLICY"]
    if set(policy) - set(DEFAULT_POLICY):
        failures.append("UNKNOWN_POLICY_KEYS")
    integer_keys = {"minimum_paper_days", "minimum_trades_per_strategy", "maximum_open_positions"}
    for key, value in policy.items():
        if key not in DEFAULT_POLICY:
            continue
        try:
            number = (_strict_integer(value, f"policy.{key}") if key in integer_keys
                      else _number(value, f"policy.{key}"))
            if number <= 0:
                raise ValueError(f"policy.{key} must be positive")
            default = DEFAULT_POLICY[key]
            if (key.startswith("minimum_") and number < default) or (
                not key.startswith("minimum_") and number > default
            ):
                failures.append(f"UNSAFE_POLICY_OVERRIDE:{key}")
            else:
                limits[key] = number
        except (TypeError, ValueError, OverflowError):
            failures.append(f"INVALID_POLICY_VALUE:{key}")
    return limits, failures


def evaluate_live_gate(
    evidence: dict[str, Any],
    runtime: dict[str, Any] | None = None,
    policy: dict[str, Any] | None = None,
    *,
    evidence_verifier: EvidenceVerifier | None = None,
    runtime_verifier: RuntimeVerifier | None = None,
) -> dict[str, Any]:
    """
    Evaluate evidence only. A trusted integration must inject both verifiers.

    The evidence verifier authenticates the complete evidence snapshot and its
    provenance. The runtime verifier authenticates the live enforcement
    attestation against the required ceilings. Neither verifier enables orders.
    """
    runtime = runtime if isinstance(runtime, dict) else {}
    evidence = evidence if isinstance(evidence, dict) else {}
    limits, failures = _validated_policy(policy)

    if runtime.get("live_trading_enabled") is not True:
        failures.append("LIVE_TRADING_SWITCH_OFF")
    if runtime.get("explicit_operator_approval") is not True:
        failures.append("EXPLICIT_OPERATOR_APPROVAL_MISSING")
    if runtime.get("withdrawals_enabled") is not False:
        failures.append("WITHDRAWALS_MUST_REMAIN_DISABLED")
    if runtime.get("production_release_approved") is not True:
        failures.append("PRODUCTION_RELEASE_NOT_APPROVED")

    provenance = evidence.get("provenance")
    if not _valid_provenance(provenance):
        failures.append("EVIDENCE_PROVENANCE_MISSING_OR_INVALID")
    if not callable(evidence_verifier):
        failures.append("TRUSTED_EVIDENCE_VERIFIER_MISSING")
    else:
        try:
            if evidence_verifier(evidence) is not True:
                failures.append("EVIDENCE_AUTHENTICATION_FAILED")
        except Exception:
            failures.append("EVIDENCE_AUTHENTICATION_FAILED")

    try:
        days = _strict_integer(evidence["completed_paper_days"], "completed_paper_days")
        if days < limits["minimum_paper_days"]:
            failures.append("INSUFFICIENT_PAPER_DAYS")
    except (KeyError, TypeError, ValueError, OverflowError):
        failures.append("PAPER_DAY_EVIDENCE_MISSING_OR_INVALID")

    trades = evidence.get("trades_per_strategy")
    if not isinstance(trades, dict) or set(trades) != EXPECTED_STRATEGIES:
        failures.append("STRATEGY_SET_MISMATCH")
    if isinstance(trades, dict):
        for strategy in EXPECTED_STRATEGIES:
            try:
                count = _strict_integer(trades[strategy], f"trades_per_strategy.{strategy}")
                if count < limits["minimum_trades_per_strategy"]:
                    failures.append(f"INSUFFICIENT_TRADES:{strategy}")
            except (KeyError, TypeError, ValueError, OverflowError):
                failures.append(f"INVALID_TRADE_COUNT:{strategy}")

    checks = (
        ("stress_net_return_pct", lambda x: x > 0, "STRESS_NET_RETURN_NOT_POSITIVE"),
        ("stress_profit_factor", lambda x: x >= limits["minimum_profit_factor"], "STRESS_PROFIT_FACTOR_TOO_LOW"),
        ("max_drawdown_pct", lambda x: 0 <= x <= limits["maximum_drawdown_pct"], "DRAWDOWN_LIMIT_EXCEEDED"),
    )
    for field, predicate, reason in checks:
        try:
            if not predicate(_number(evidence[field], field)):
                failures.append(reason)
        except (KeyError, TypeError, ValueError, OverflowError):
            failures.append(f"INVALID_OR_MISSING:{field}")

    proofs = evidence.get("proofs")
    if not isinstance(proofs, dict):
        failures.append("EVIDENCE_PROOFS_MISSING")
        proofs = {}
    for name in REQUIRED_PROOFS:
        if not _valid_provenance(proofs.get(name)):
            failures.append(f"PROOF_PROVENANCE_INVALID:{name}")

    ceilings = {
        "risk_per_trade_pct": limits["maximum_risk_per_trade_pct"],
        "position_notional_pct": limits["maximum_position_notional_pct"],
        "leverage": limits["maximum_leverage"],
        "max_open_positions": limits["maximum_open_positions"],
        "daily_loss_stop_pct": limits["maximum_daily_loss_pct"],
        "weekly_loss_stop_pct": limits["maximum_weekly_loss_pct"],
    }
    attestation = runtime.get("risk_enforcement_attestation")
    if not _valid_provenance(attestation):
        failures.append("RUNTIME_ENFORCEMENT_ATTESTATION_MISSING_OR_INVALID")
    if not callable(runtime_verifier):
        failures.append("TRUSTED_RUNTIME_VERIFIER_MISSING")
    else:
        try:
            if runtime_verifier(attestation, ceilings) is not True:
                failures.append("RUNTIME_ENFORCEMENT_NOT_VERIFIED")
        except Exception:
            failures.append("RUNTIME_ENFORCEMENT_NOT_VERIFIED")

    passed = not failures
    return {
        "decision": "EVIDENCE_GATE_PASSED_NO_EXECUTION" if passed else "DENY_LIVE_ORDERS",
        "evidence_gate_passed": passed,
        "failures": failures,
        "policy": limits,
        "execution_enabled": False,
        "orders_submitted": 0,
        "withdrawals_enabled": False,
        "note": "Evidence evaluation only; no exchange client or order execution is enabled.",
    }
