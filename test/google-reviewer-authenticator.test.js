import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  createGoogleReviewerAuthenticator,
  GOOGLE_OIDC_ISSUER,
  GOOGLE_OIDC_JWKS_URI
} from "../src/google-reviewer-authenticator.js";

const now = 1800000000000;
const audience = "okx-preview-client-id.apps.googleusercontent.com";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "google-test-key", use: "sig", alg: "RS256", key_ops: ["verify"] };
const env = {
  GOOGLE_OAUTH_CLIENT_ID: audience,
  GOOGLE_REVIEWER_SUBJECTS: "google-sub-123"
};
function token(sub = "google-sub-123", extra = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT", kid: "google-test-key" });
  const claims = encode({
    iss: GOOGLE_OIDC_ISSUER, aud: audience, sub,
    iat: Math.floor(now / 1000) - 10, exp: Math.floor(now / 1000) + 300,
    roles: ["attacker"], ...extra
  });
  const input = header + "." + claims;
  return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
}
function fetchImpl(url, options) {
  assert.equal(url, GOOGLE_OIDC_JWKS_URI);
  assert.equal(options.method, "GET");
  assert.equal(options.redirect, "error");
  return Promise.resolve(new Response(JSON.stringify({ keys: [jwk] }), {
    status: 200, headers: { "content-type": "application/json", "cache-control": "max-age=60" }
  }));
}
const request = value => ({ headers: { authorization: "Bearer " + value } });

test("requires explicit OAuth client ID and reviewer subject configuration", () => {
  assert.throws(() => createGoogleReviewerAuthenticator({ env: {}, fetchImpl }), /GOOGLE_REVIEWER_CONFIGURATION_MISSING/);
  assert.throws(() => createGoogleReviewerAuthenticator({ env: { ...env, GOOGLE_OAUTH_CLIENT_ID: " " }, fetchImpl }), /GOOGLE_REVIEWER_CONFIGURATION_MISSING/);
  assert.throws(() => createGoogleReviewerAuthenticator({ env: { ...env, GOOGLE_REVIEWER_SUBJECTS: undefined }, fetchImpl }), /GOOGLE_REVIEWER_CONFIGURATION_MISSING/);
});

test("rejects malformed, duplicate, or oversized reviewer subject lists", () => {
  for (const subjects of ["", "one,,two", "same,same", "subject with spaces", Array(101).fill("x").join(",")]) {
    assert.throws(() => createGoogleReviewerAuthenticator({
      env: { ...env, GOOGLE_REVIEWER_SUBJECTS: subjects }, fetchImpl
    }), /GOOGLE_REVIEWER_SUBJECTS_INVALID/);
  }
});

test("authenticates only a configured Google subject using fixed Google issuer and JWKS", async () => {
  const verify = createGoogleReviewerAuthenticator({ env, fetchImpl, clock: () => now });
  const principal = await verify(request(token()));
  assert.deepEqual({ ...principal, roles: [...principal.roles] }, {
    subject: "google-sub-123", roles: ["reviewer"]
  });
});

test("does not trust token role claims or non-allowlisted Google subjects", async () => {
  const verify = createGoogleReviewerAuthenticator({ env, fetchImpl, clock: () => now });
  assert.equal(await verify(request(token("attacker", { roles: ["reviewer"] }))), null);
});

test("rejects wrong OAuth audience and non-Google issuer", async () => {
  const verify = createGoogleReviewerAuthenticator({ env, fetchImpl, clock: () => now });
  assert.equal(await verify(request(token("google-sub-123", { aud: "another-client" }))), null);
  assert.equal(await verify(request(token("google-sub-123", { iss: "https://attacker.example" }))), null);
});

test("fails closed when pinned Google JWKS cannot be fetched", async () => {
  const verify = createGoogleReviewerAuthenticator({
    env, fetchImpl: async () => { throw new Error("offline"); }, clock: () => now
  });
  await assert.rejects(() => verify(request(token())), /offline/);
});
