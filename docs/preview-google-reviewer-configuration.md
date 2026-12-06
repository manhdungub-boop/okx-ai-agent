# Preview Google OIDC reviewer configuration

This is the configuration contract for the Google reviewer verifier used by the OKX Demo execution Durable Object. It does not enable an HTTP endpoint, approve an order, create a Cloudflare resource, or authorize Production use.

## Fixed trust anchors

The implementation pins these values in source code:

- Issuer: `https://accounts.google.com`
- JWKS URI: `https://www.googleapis.com/oauth2/v3/certs`
- Algorithm: RS256
- Audience: exact `GOOGLE_OAUTH_CLIENT_ID`
- Reviewer role: derived only when the verified Google `sub` is present in the server-side allowlist

The verifier uses WebCrypto for Cloudflare Workers compatibility. It does not follow `jku`, `x5u`, token-selected discovery URLs, environment-supplied issuer overrides, or token-supplied role claims.

## Required Preview-only values

The execution Durable Object fails closed unless both values are provisioned:

- `GOOGLE_OAUTH_CLIENT_ID`: exact OAuth client ID expected in the Google ID-token audience.
- `GOOGLE_REVIEWER_SUBJECTS`: comma-separated list of unique, independently verified Google OIDC `sub` identifiers (maximum 100).

Empty, malformed, duplicate, or oversized subject lists are rejected. Email addresses, display names, wildcard subjects, and first-login enrollment are not accepted as reviewer identity.

## Provisioning rules

1. Use a dedicated Google OAuth client for the isolated Preview hostname/project. Do not reuse Production credentials.
2. Configure the Google OAuth consent screen and exact redirect URI for the Preview login callback before exposing any reviewer route.
3. Use Authorization Code with PKCE, state and nonce validation. Keep session cookies Secure, HttpOnly and SameSite=Lax; do not store ID tokens in local storage.
4. Obtain the stable `sub` from a verified Google ID token whose issuer and audience match the pinned values.
5. Independently verify the intended reviewer identity with the project owner before adding that `sub` to the allowlist.
6. Store the client ID and subject allowlist only in the isolated Preview Worker environment. Store any OAuth client secret only in the secure secret store if the chosen server-side code-exchange flow requires one.
7. Never commit OAuth values, ID tokens, reviewer subjects, or secrets to Git, issue comments, logs, or this document.
8. Do not add a reviewer subject until the identity and reviewer role have been verified out of band.

## One-time Google subject diagnostic

The Worker includes an opt-in `GET /auth/google/sub-diagnostic/start` route for recovering the intended reviewer's stable Google `sub` before the subject allowlist is populated. It is disabled by default with `GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED=false` and is intended only for the isolated Preview Worker.

When explicitly enabled in Preview, the route reuses the existing Authorization Code + PKCE flow, single-use state, transaction-bound nonce, pinned Google JWKS signature verification, exact OAuth audience, issuer, expiry, and authorized-party checks. It additionally requires `email_verified=true` and an exact match to the Preview-only `OKX_DEMO_ACCESS_REVIEWER_EMAIL`. The callback returns only `{ "sub": "..." }` with `Cache-Control: no-store`; it does not create a reviewer session, add an allowlist entry, approve an order, or enable order writes. The diagnostic principal has no reviewer role.

Enable the flag only after the isolated Preview account and cost boundary are verified. Obtain the subject, add it manually to `GOOGLE_REVIEWER_SUBJECTS`, then immediately disable the diagnostic flag. Never log or share the ID token, access token, transaction cookie, or client secret. Do not enable this route in Production.

## Current deployment gate

The Google OIDC verifier and OAuth/PKCE handler are present in this source branch, but this diagnostic change is not deployed. Account 92 already contains an existing Worker named `okx-ai-agent-preview`; it must not be overwritten. The dedicated target `okx-ai-agent-preview-sub-diagnostic` has not yet been deployed. The existing Worker's deployed `GOOGLE_REVIEWER_SUBJECTS` value is an unverified placeholder, while this source branch intentionally leaves the allowlist empty; do not copy the placeholder into the new deployment. The deployment workflow remains intentionally disabled until the Billing Read OAuth scope, account-scoped CI credential, dedicated Wrangler configuration, and free-cost boundary are independently verified. The diagnostic flag remains `false`; execution and order writes remain disabled. Do not manually bypass the workflow gate or deploy from the existing Worker.
