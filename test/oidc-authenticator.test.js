import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createOidcBearerAuthenticator } from "../src/oidc-authenticator.js";
import { createPinnedJwksProvider } from "../src/jwks-provider.js";

const now = 1800000000000;
const issuer = "https://identity.example.test/";
const audience = "okx-preview-reviewer";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key-1", use: "sig", alg: "RS256", key_ops: ["verify"] };

function token(overrides = {}, headerOverrides = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: "test-key-1", ...headerOverrides };
  const claims = {
    iss: issuer, aud: audience, sub: "reviewer-123",
    iat: Math.floor(now / 1000) - 10, exp: Math.floor(now / 1000) + 300,
    roles: ["reviewer"], ...overrides
  };
  const enc = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = enc(header) + "." + enc(claims);
  return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
}

function authenticator(options = {}) {
  return createOidcBearerAuthenticator({
    issuer, audience, getJwks: async () => ({ keys: [jwk] }), clock: () => now, ...options
  });
}
const request = value => ({ headers: { authorization: value } });

test("accepts a valid signed reviewer token and returns only trusted identity claims", async () => {
  const principal = await authenticator()(request("Bearer " + token()));
  assert.deepEqual({ ...principal, roles: [...principal.roles] }, { subject: "reviewer-123", roles: ["reviewer"] });
  assert.equal(Object.isFrozen(principal), true);
});

test("rejects missing, malformed, and non-Bearer authorization", async () => {
  const verify = authenticator();
  assert.equal(await verify({ headers: {} }), null);
  assert.equal(await verify(request("Basic abc")), null);
  assert.equal(await verify(request("Bearer not.a.jwt.extra")), null);
});

test("rejects wrong signature, algorithm confusion, and unknown key id", async () => {
  const verify = authenticator();
  const forged = token();
  const pieces = forged.split(".");
  pieces[1] = Buffer.from(JSON.stringify({ iss: issuer, aud: audience, sub: "attacker", iat: 1799999990, exp: 1800000300, roles: ["reviewer"] })).toString("base64url");
  assert.equal(await verify(request("Bearer " + pieces.join("."))), null);
  assert.equal(await verify(request("Bearer " + token({}, { alg: "none" }))), null);
  assert.equal(await verify(request("Bearer " + token({}, { kid: "unknown" }))), null);
});

test("rejects issuer, audience, expiry, not-before, and issued-at violations", async () => {
  const verify = authenticator();
  for (const claims of [
    { iss: "https://attacker.test/" },
    { aud: "other-client" },
    { exp: Math.floor(now / 1000) - 120 },
    { nbf: Math.floor(now / 1000) + 120 },
    { iat: Math.floor(now / 1000) + 120 },
    { iat: 1800000000, exp: 1800000000 }
  ]) assert.equal(await verify(request("Bearer " + token(claims))), null);
});

test("requires reviewer role at configured claim path", async () => {
  assert.equal(await authenticator()(request("Bearer " + token({ roles: ["reader"] }))), null);
  const nested = authenticator({ roleClaim: "realm_access.roles" });
  assert.equal(await nested(request("Bearer " + token({ roles: ["reader"] }))), null);
  assert.equal(await nested(request("Bearer " + token({ realm_access: { roles: ["reviewer"] } }))) !== null, true);
});

test("fails closed on ambiguous JWKS keys and reports JWKS provider outages", async () => {
  const duplicate = authenticator({ getJwks: async () => ({ keys: [jwk, jwk] }) });
  assert.equal(await duplicate(request("Bearer " + token())), null);
  const unavailable = authenticator({ getJwks: async () => { throw new Error("offline"); } });
  await assert.rejects(() => unavailable(request("Bearer " + token())), /offline/);
});

test("rejects unsafe configuration", () => {
  assert.throws(() => createOidcBearerAuthenticator({ issuer, audience }), /INVALID_OIDC_CONFIGURATION/);
  assert.throws(() => createOidcBearerAuthenticator({ issuer, audience, getJwks: async () => ({ keys: [] }), clockToleranceSeconds: 301 }), /INVALID_OIDC_CONFIGURATION/);
});


test("supports a server-configured OIDC subject allowlist without trusting token role claims",async()=>{
  const verify=authenticator({allowedSubjects:["reviewer-123"]});
  const principal=await verify(request("Bearer "+token({roles:["untrusted-admin"]})));
  assert.deepEqual({...principal,roles:[...principal.roles]},{subject:"reviewer-123",roles:["reviewer"]});
});

test("rejects non-allowlisted subjects even when their token claims reviewer role",async()=>{
  const verify=authenticator({allowedSubjects:["reviewer-allowed"]});
  assert.equal(await verify(request("Bearer "+token({sub:"reviewer-123",roles:["reviewer"]}))),null);
});

test("requires a non-empty, unique, bounded reviewer subject allowlist",()=>{
  for(const allowedSubjects of [[],[""],["same","same"],Array(101).fill("reviewer")]){
    assert.throws(()=>createOidcBearerAuthenticator({
      issuer,audience,getJwks:async()=>({keys:[jwk]}),allowedSubjects
    }),/INVALID_OIDC_CONFIGURATION/);
  }
});


test("combines pinned JWKS retrieval with a server-side reviewer subject allowlist",async()=>{
  let requestedUrl;
  const jwksUri="https://identity.example.test/.well-known/jwks.json";
  const provider=createPinnedJwksProvider({
    issuer,jwksUri,
    fetchImpl:async(url,options)=>{
      requestedUrl=url;
      assert.equal(options.method,"GET");
      assert.equal(options.redirect,"error");
      return new Response(JSON.stringify({keys:[jwk]}),{
        status:200,
        headers:{"content-type":"application/json","cache-control":"max-age=60"}
      });
    },
    clock:()=>now
  });
  const verify=createOidcBearerAuthenticator({
    issuer,audience,getJwks:provider.getJwks,
    allowedSubjects:["reviewer-123"],clock:()=>now
  });
  const principal=await verify(request("Bearer "+token({roles:["attacker"]})));
  assert.equal(requestedUrl,jwksUri);
  assert.deepEqual({...principal,roles:[...principal.roles]},{subject:"reviewer-123",roles:["reviewer"]});
});
