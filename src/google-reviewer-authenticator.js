import { createOidcBearerAuthenticator } from "./oidc-authenticator.js";
import { createPinnedJwksProvider } from "./jwks-provider.js";

// Google issuer and signing-key endpoint are fixed trust anchors, not env or token inputs.
export const GOOGLE_OIDC_ISSUER = "https://accounts.google.com";
export const GOOGLE_OIDC_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";

/**
 * Build a fail-closed Google reviewer authenticator from operator-provisioned
 * Preview environment configuration. No credentials or identities are inferred.
 */
export function createGoogleReviewerAuthenticator({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now()
} = {}) {
  const audience = env?.GOOGLE_OAUTH_CLIENT_ID;
  const configuredSubjects = env?.GOOGLE_REVIEWER_SUBJECTS;
  if (typeof audience !== "string" || audience.trim() !== audience ||
      audience.length < 10 || audience.length > 512 ||
      typeof configuredSubjects !== "string" || configuredSubjects.length > 25_600) {
    throw new Error("GOOGLE_REVIEWER_CONFIGURATION_MISSING");
  }

  const allowedSubjects = configuredSubjects.split(",").map(subject => subject.trim());
  if (allowedSubjects.length < 1 || allowedSubjects.length > 100 ||
      allowedSubjects.some(subject => !/^[A-Za-z0-9_-]{1,256}$/.test(subject)) ||
      new Set(allowedSubjects).size !== allowedSubjects.length) {
    throw new Error("GOOGLE_REVIEWER_SUBJECTS_INVALID");
  }

  const jwks = createPinnedJwksProvider({
    issuer: GOOGLE_OIDC_ISSUER,
    jwksUri: GOOGLE_OIDC_JWKS_URI,
    fetchImpl,
    clock
  });
  return createOidcBearerAuthenticator({
    issuer: GOOGLE_OIDC_ISSUER,
    audience,
    getJwks: jwks.getJwks,
    allowedSubjects,
    clock
  });
}
