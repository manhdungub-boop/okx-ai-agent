# OKX Preview owner authentication

The isolated `okx-ai-agent-preview` Worker is protected by a Cloudflare Access self-hosted application on its exact `workers.dev` hostname.

- Access application: `OKX AI Agent Preview - owner only`
- Access policy: allow only the project owner's Google identity email.
- Worker runtime: obtains the identity from the Workers platform Access context; it does not trust caller-supplied identity headers.
- Reviewer adapter: requires the platform-provided identity email to match `OKX_DEMO_ACCESS_REVIEWER_EMAIL` exactly after trimming and case normalization.
- Durable Object: stores a short-lived, revocable reviewer session under the dedicated Preview execution scope and independently enforces the configured reviewer subject.
- The Cloudflare Access reviewer subject is an internal Preview role label, not a Google OIDC `sub`. This path removes the dependency on provisioning a Google OAuth client solely for Preview reviewer authentication.
- Google OAuth remains fail-closed unless its own client configuration and exact OIDC subject allowlist are provisioned independently.

## Trading safety

This deployment is inert with respect to exchange order writes. `OKX_DEMO_ORDER_WRITES_ENABLED` remains `false`. No cron schedule, Production Worker, DNS, Production D1, or Live trading configuration is changed.

A successful deploy or health response does not authorize order writes. Demo execution still requires authenticated owner review, CSRF validation, approval/idempotency, fresh risk state, order reconciliation, and end-to-end lifecycle validation.
