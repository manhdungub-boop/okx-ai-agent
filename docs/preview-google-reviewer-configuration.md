# Preview Google reviewer identity configuration

This document describes the configuration contract for the Google reviewer authenticator. It does not enable an HTTP endpoint, approve recovery, create a Cloudflare resource, or authorize Production use.

## Fixed trust anchors

The implementation pins these values in source code:

- OIDC issuer: `https://accounts.google.com`
- JWKS URI: `https://www.googleapis.com/oauth2/v3/certs`
- Signing algorithm: RS256
- Reviewer role: derived only after the verified `sub` claim matches the server-side allowlist

The verifier never follows `jku`, `x5u`, discovery URLs, issuer overrides, or JWKS URLs supplied by a token or runtime configuration.

## Required Preview-only values

The factory requires both values and fails closed if either is missing:

- `GOOGLE_OAUTH_CLIENT_ID`: the exact OAuth client ID used as the expected ID-token audience.
- `GOOGLE_REVIEWER_SUBJECTS`: comma-separated, unique Google OIDC `sub` identifiers provisioned by an authorized operator.

The subject list is bounded to 100 entries. Empty entries, whitespace, duplicate entries, and malformed values are rejected. The implementation does not support first-login enrollment, email-address matching, wildcard subjects, or token-supplied role claims.

## Provisioning rules

1. Create/use an OAuth client only in an isolated Preview project. Do not reuse Production credentials.
2. Obtain the stable `sub` only from an independently verified Google ID token issued for the exact configured client ID. Do not infer it from an email address or display name.
3. Independently verify the reviewer identity with the project owner before adding the subject to the allowlist.
4. Store both values only in the Preview secret/configuration store when an isolated Preview runtime is deliberately provisioned. Never commit them to Git, issue comments, logs, or this document.
5. Do not add a reviewer subject until the authenticated operator and intended role have been verified out of band.
6. Keep the factory unwired / unavailable while either value is absent. Missing configuration is a hard stop, not a reason to fall back to an unauthenticated route or auto-enroll.

## Current state

The factory and tests exist in Draft PR #34. No real OAuth client ID or reviewer subject has been provisioned. No Worker, Durable Object, route, or secret has been created or changed by this work. The recovery write path remains disabled and is not implemented by this authenticator.
