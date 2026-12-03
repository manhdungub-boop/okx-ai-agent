#!/usr/bin/env python3
"""Fail-closed evidence gate; never connects to OKX or submits orders."""
from __future__ import annotations
import math
from typing import Any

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
EXPECTED_STRATEGIES = {
    "SPOT_TREND",
    "FUTURES_TREND",
    "MEAN_REVERSION",
}

REQUIRED_FLAGS = (
    "out_of_sample_positive", "all_walk_forward_windows_positive",
    "stress_test_positive_after_fees_slippage_funding_basis",
    "demo_end_to_end_passed", "market_data_health_passed",
    "funding_and_basis_data_valid", "duplicate_order_protection_passed",
    "state_recovery_test_passed", "audit_log_test_passed",
    "emergency_stop_test_passed", "position_reconciliation_passed",
    "rollback_plan_verified",
)

def _number(value: Any, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be numeric, not boolean")
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be numeric") from None
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    return result

def _strict_integer(value: Any, name: str) -> int:
    """Accept actual integers only; bools and truncatable floats are invalid."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer")
    return value

def _validated_policy(policy: Any) -> tuple[dict[str, Any], list[str]]:
    """Allow only known, finite, stricter-than-default policy overrides."""
    limits = dict(DEFAULT_POLICY)
    failures: list[str] = []
    if policy is None:
        return limits, failures
    if not isinstance(policy, dict):
        return limits, ["INVALID_POLICY"]
    unknown = set(policy) - set(DEFAULT_POLICY)
    if unknown:
        failures.append("UNKNOWN_POLICY_KEYS")
    for key, value in policy.items():
        if key not in DEFAULT_POLICY:
            continue
        try:
            number = _number(value, f"policy.{key}")
            if key in ("minimum_paper_days", "minimum_trades_per_strategy", "maximum_open_positions"):
                integer = _strict_integer(value, f"policy.{key}")
                number = integer
            if number <= 0:
                raise ValueError(f"policy.{key} must be positive")
            default = DEFAULT_POLICY[key]
            is_minimum = key.startswith("minimum_")
            if (is_minimum and number < default) or (not is_minimum and number > default):
                failures.append(f"UNSAFE_POLICY_OVERRIDE:{key}")
            else:
                limits[key] = number
        except (TypeError, ValueError, OverflowError):
            failures.append(f"INVALID_POLICY_VALUE:{key}")
    return limits, failures

def evaluate_live_gate(evidence: dict[str, Any], runtime: dict[str, Any] | None = None, policy: dict[str, float] | None = None) -> dict[str, Any]:
    """Return an evidence result only; this function never enables execution."""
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
    try:
        days = _strict_integer(evidence["completed_paper_days"], "completed_paper_days")
        if days < limits["minimum_paper_days"]:
            failures.append("INSUFFICIENT_PAPER_DAYS")
    except (KeyError, TypeError, ValueError, OverflowError):
        failures.append("PAPER_DAY_EVIDENCE_MISSING_OR_INVALID")
    trades = evidence.get("trades_per_strategy")
    if not isinstance(trades, dict) or not trades:
        failures.append("STRATEGY_TRADE_COUNTS_MISSING")
    else:
        if set(trades) != EXPECTED_STRATEGIES:
            failures.append("STRATEGY_SET_MISMATCH")
        for strategy, count in trades.items():
            try:
                count_value = _strict_integer(count, f"trades_per_strategy.{strategy}")
                if count_value < limits["minimum_trades_per_strategy"]:
                    failures.append(f"INSUFFICIENT_TRADES:{strategy}")
            except (TypeError, ValueError, OverflowError):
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
    for flag in REQUIRED_FLAGS:
        if evidence.get(flag) is not True:
            failures.append(f"EVIDENCE_NOT_PASSED:{flag}")
    risk = evidence.get("risk_limits", {})
    if not isinstance(risk, dict):
        failures.append("RISK_LIMITS_MUST_BE_OBJECT")
        risk = {}
    ceilings = {
        "risk_per_trade_pct": limits["maximum_risk_per_trade_pct"],
        "position_notional_pct": limits["maximum_position_notional_pct"],
        "leverage": limits["maximum_leverage"],
        "max_open_positions": limits["maximum_open_positions"],
        "daily_loss_stop_pct": limits["maximum_daily_loss_pct"],
        "weekly_loss_stop_pct": limits["maximum_weekly_loss_pct"],
    }
    if set(risk) - set(ceilings):
        failures.append("UNKNOWN_RISK_LIMIT_KEYS")
    for key, maximum in ceilings.items():
        try:
            if key == "max_open_positions":
                actual = _strict_integer(risk[key], f"risk_limits.{key}")
            else:
                actual = _number(risk[key], f"risk_limits.{key}")
            if actual <= 0 or actual > maximum:
                failures.append(f"RISK_LIMIT_EXCEEDED:{key}")
        except (KeyError, TypeError, ValueError, OverflowError):
            failures.append(f"RISK_LIMIT_MISSING_OR_INVALID:{key}")
    passed = not failures
    return {
        "decision": "EVIDENCE_GATE_PASSED_NO_EXECUTION" if passed else "DENY_LIVE_ORDERS",
        "authorized": passed, "evidence_gate_passed": passed, "failures": failures, "policy": limits,
        "execution_enabled": False, "orders_submitted": 0, "withdrawals_enabled": False,
        "note": "Evidence gate only; no exchange client or order execution is enabled.",
    }
