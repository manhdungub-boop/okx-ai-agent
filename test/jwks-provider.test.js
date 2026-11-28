import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createPinnedJwksProvider } from "../src/jwks-provider.js";

const issuer = "https://identity.example.test/";
const jwksUri = "https://identity.example.test/.well-known/jwks.json";
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyA = { ...publicKey.export({ format: "jwk" }), kid: "key-a", use: "sig", alg: "RS256", key_ops: ["verify"] };
const keyB = { ...publicKey.export({ format: "jwk" }), kid: "key-b", use: "sig", alg: "RS256", key_ops: ["verify"] };

function response(document, { status = 200, contentType = "application/json", cacheControl = "max-age=60" } = {}) {
  return new Response(JSON.stringify(document), {
    status,
    headers: { "content-type": contentType, "cache-control": cacheControl }
  });
}
function provider(fetchImpl, options = {}) {
  return createPinnedJwksProvider({ issuer, jwksUri, fetchImpl, ...options });
}

test("requires an explicit pinned HTTPS JWKS URL and safe limits", () => {
  assert.throws(() => createPinnedJwksProvider({ issuer: "http://identity.example.test/", jwksUri, fetchImpl: async () => response({ keys: [keyA] }) }), /INVALID_JWKS_CONFIGURATION/);
  assert.throws(() => createPinnedJwksProvider({ issuer, jwksUri: "http://identity.example.test/keys", fetchImpl: async () => response({ keys: [keyA] }) }), /INVALID_JWKS_CONFIGURATION/);
  assert.throws(() => createPinnedJwksProvider({ issuer, jwksUri: "https://user:pass@identity.example.test/keys", fetchImpl: async () => response({ keys: [keyA] }) }), /INVALID_JWKS_CONFIGURATION/);
  assert.throws(() => createPinnedJwksProvider({ issuer, jwksUri, fetchImpl: async () => response({ keys: [keyA] }), maxKeys: 129 }), /INVALID_JWKS_CONFIGURATION/);
});

test("fetches only the configured URL with redirect rejection and caches keys", async () => {
  let calls = 0;
  let requestedUrl;
  let requestOptions;
  const getJwks = provider(async (url, options) => {
    calls++;
    requestedUrl = url;
    requestOptions = options;
    return response({ keys: [keyA] });
  });
  const first = await getJwks.getJwks({ kid: "key-a" });
  const second = await getJwks.getJwks({ kid: "key-a" });
  assert.equal(calls, 1);
  assert.equal(requestedUrl, jwksUri);
  assert.equal(requestOptions.redirect, "error");
  assert.equal(requestOptions.method, "GET");
  assert.equal(first.keys[0].kid, "key-a");
  assert.equal(first, second);
  assert.equal(Object.isFrozen(first.keys[0]), true);
});

test("refreshes once for an unknown kid and applies a cooldown", async () => {
  let calls = 0;
  let now = 1_800_000_000_000;
  const getJwks = provider(async () => {
    calls++;
    return response({ keys: calls === 1 ? [keyA] : [keyA, keyB] });
  }, { clock: () => now, unknownKidCooldownMs: 5_000 });
  await getJwks.getJwks({ kid: "key-a" });
  const rotated = await getJwks.getJwks({ kid: "key-b" });
  assert.equal(calls, 2);
  assert.equal(rotated.keys.some(key => key.kid === "key-b"), true);
  await getJwks.getJwks({ kid: "unknown-kid" });
  assert.equal(calls, 2);
  now += 5_001;
  await getJwks.getJwks({ kid: "unknown-kid" });
  assert.equal(calls, 3);
});

test("honors no-store and no-cache response directives", async () => {
  let calls = 0;
  const getJwks = provider(async () => {
    calls++;
    return response({ keys: [keyA] }, { cacheControl: "no-store" });
  });
  await getJwks.getJwks();
  await getJwks.getJwks();
  assert.equal(calls, 2);
});

test("expires cache using bounded max-age", async () => {
  let calls = 0;
  let now = 1_800_000_000_000;
  const getJwks = provider(async () => {
    calls++;
    return response({ keys: [keyA] }, { cacheControl: "public, max-age=1" });
  }, { clock: () => now, ttlMs: 5_000, maxTtlMs: 10_000 });
  await getJwks.getJwks();
  now += 999;
  await getJwks.getJwks();
  assert.equal(calls, 1);
  now += 2;
  await getJwks.getJwks();
  assert.equal(calls, 2);
});

test("fails closed on HTTP, content type, JSON, key, and size errors", async () => {
  const cases = [
    [async () => response({ keys: [keyA] }, { status: 503 }), /JWKS_HTTP_ERROR/],
    [async () => response({ keys: [keyA] }, { contentType: "text/plain" }), /JWKS_CONTENT_TYPE_INVALID/],
    [async () => new Response("{bad", { status: 200, headers: { "content-type": "application/json" } }), /JWKS_JSON_INVALID/],
    [async () => response({ keys: [{ ...keyA, use: "enc" }] }), /JWKS_KEYS_INVALID/],
    [async () => response({ keys: [keyA, { ...keyA }] }), /JWKS_KEYS_INVALID/],
    [async () => response({ keys: [keyA] }), /JWKS_RESPONSE_TOO_LARGE/]
  ];
  for (let i = 0; i < cases.length; i++) {
    const [fetchImpl, error] = cases[i];
    const options = i === 5 ? { maxResponseBytes: 128 } : {};
    await assert.rejects(() => provider(fetchImpl, options).getJwks(), error);
  }
});

test("rejects oversized declared content length and too many keys", async () => {
  const oversized = async () => ({
    status: 200, ok: true,
    headers: new Headers({ "content-type": "application/json", "content-length": "999999" }),
    arrayBuffer: async () => new ArrayBuffer(0)
  });
  await assert.rejects(() => provider(oversized).getJwks(), /JWKS_RESPONSE_TOO_LARGE/);
  await assert.rejects(() => provider(async () => response({ keys: Array(33).fill(keyA) })).getJwks(), /JWKS_DOCUMENT_INVALID/);
});

test("bounds fetch timeout even when an injected fetch ignores AbortSignal", async () => {
  const getJwks = provider(() => new Promise(() => {}), { timeoutMs: 10 });
  await assert.rejects(() => getJwks.getJwks(), /JWKS_FETCH_TIMEOUT/);
});
