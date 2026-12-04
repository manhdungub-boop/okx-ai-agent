# OKX AI Agent (isolated)\n\nStandalone private repository, unrelated to AI Thực Chiến. Demo-only project. No production trading, API keys, exchange permissions, or order execution.\n

## Evidence gate module

`live_trading_gate.py` is an offline evidence evaluator only. It has no exchange
client and cannot submit orders. Its output deliberately has no `authorized`
field; even a passing result means only
`EVIDENCE_GATE_PASSED_NO_EXECUTION`.

A passing evaluation requires two trusted integration callbacks:

- `evidence_verifier` must authenticate the complete evidence snapshot and its
  provenance against a trusted source.
- `runtime_verifier` must authenticate the runtime risk-enforcement attestation
  and verify that the effective controls enforce the supplied ceilings.

Both callbacks are mandatory. Missing callbacks, invalid provenance, verifier
exceptions, or failed verification deny the gate. The provenance shape checks
inside this module are not cryptographic authentication. The unit-test verifier
functions are fixtures only; they are not production trust anchors and must
never be wired into a deployed runtime.

No trusted verifier integration, live risk-control attestation, independent
security review, or production release approval is included in this isolated
module. It remains non-deployable and must not be treated as permission to
enable Demo order writes or Live trading.
