# OKX Demo credential rotation checklist

This applies only to the isolated GitHub Actions `preview` environment. It does not configure Production and does not enable order submission.

## Required matching credential set

The three values must come from the same currently active OKX Demo API key:

- `OKX_DEMO_API_KEY`
- `OKX_DEMO_SECRET_KEY`
- `OKX_DEMO_PASSPHRASE`

If any one value is rotated, re-save all three values together in the GitHub `preview` environment. Never paste them into issues, pull requests, chat, source files, logs or GitHub plaintext variables.

## Permission requirements

- Use an API key created for the OKX Demo environment.
- Grant only the permissions required by the isolated test: Read and, later, Trade.
- Do not grant Withdraw or transfer permissions.
- Keep the Demo/simulated-trading header enabled for every request.
- Do not weaken IP restrictions simply to make a CI runner work. If an IP restriction blocks hosted runners, move the validation to a controlled Preview runtime with a stable egress path.

## Validation sequence

1. Save the matching three values in the GitHub `preview` environment.
2. In GitHub Actions, dispatch `OKX Demo Read-only Validation` from the exact branch `preview/demo-execution-ledger-v1`; do not select another branch.
3. Require the `validate-demo-readonly` job itself to complete with `success` (not merely a completed workflow run), and require HTTP success plus OKX API code `0` for account balance, positions, account config, account-position-risk and leverage-info.
4. Confirm equity and cash-balance snapshots persist in the temporary Preview ledger.
5. Only after the read-only check passes may the write-capable Demo integration be considered for separate review. Each order must still pass the independent risk engine and explicit human approval gate.

A read-only HTTP `401` means the current credentials or key access configuration cannot authenticate. It is not permission to retry with different endpoints, bypass authentication, disable security restrictions, or submit an order.
