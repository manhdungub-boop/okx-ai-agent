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

## Current state

The Worker-compatible Google ID-token verifier, Durable Object approval re-verification, and Preview execution HTTP composition are present on the Draft Preview branch. The Worker route returns 404 unless `OKX_DEMO_EXECUTION_ENABLED=true`; the runtime additionally refuses to start unless `OKX_DEMO_ORDER_WRITES_ENABLED=true` and all Demo/Google configuration is present. No real Google OAuth client ID, reviewer subject, callback hostname, or browser OAuth/PKCE session flow has been provisioned. The Cloudflare account has no execution Durable Object namespace or deployed Worker. Demo trading is therefore still blocked.
