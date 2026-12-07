import test from "node:test";
import assert from "node:assert/strict";
import {
  createPkceTransaction,
  createS256Challenge,
  exchangeGoogleAuthorizationCode,
  probeGoogleTokenEndpoint
} from "../src/google-reviewer-oauth-pkce.js";

const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

test("S256 challenge matches the RFC 7636 known vector", async () => {
  assert.equal(await createS256Challenge(RFC_VERIFIER), RFC_CHALLENGE);
});

test("PKCE transaction creates independent high-entropy state, nonce, verifier and S256 challenge", async () => {
  const value = await createPkceTransaction();
  assert.match(value.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(value.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.match(value.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(value.challenge, await createS256Challenge(value.verifier));
  assert.equal(new Set([value.state, value.nonce, value.verifier]).size, 3);
});

test("PKCE generation fails closed without cryptographically secure randomness and digest", async () => {
  await assert.rejects(() => createPkceTransaction({ cryptoProvider: {} }), /CRYPTO_UNAVAILABLE/);
  await assert.rejects(() => createPkceTransaction({
    cryptoProvider: { getRandomValues: () => new Uint8Array(32) }
  }), /CRYPTO_UNAVAILABLE/);
});

test("Google token exchange posts only to the fixed endpoint with PKCE and bounded timeout", async () => {
  let observed;
  const response = new Response(JSON.stringify({ id_token: "signed-id-token", token_type: "Bearer" }), {
    status: 200, headers: { "content-type": "application/json; charset=utf-8" }
  });
  const result = await exchangeGoogleAuthorizationCode({
    code: "authorization-code",
    verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "preview-client-id",
    clientSecret: "preview-client-secret",
    fetchImpl: async (url, init) => { observed = { url, init }; return response; },
    timeoutMs: 2_000
  });
  assert.equal(observed.url, "https://oauth2.googleapis.com/token");
  assert.equal(observed.init.method, "POST");
  assert.equal(observed.init.redirect, "manual");
  assert.equal(observed.init.headers["content-type"], "application/x-www-form-urlencoded");
  const body = new URLSearchParams(observed.init.body);
  assert.equal(body.get("code"), "authorization-code");
  assert.equal(body.get("code_verifier"), "v".repeat(43));
  assert.equal(body.get("client_secret"), "preview-client-secret");
  assert.equal(result.id_token, "signed-id-token");
});

test("Google token exchange refuses HTTP redirects without following them", async () => {
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret",
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://untrusted.example.test/" } })
  }), error => {
    assert.equal(error.message, "GOOGLE_TOKEN_EXCHANGE_FAILED");
    assert.equal(error.diagnosticCode, "http_status_302");
    return true;
  });
});

test("Google token exchange rejects non-success status and non-JSON content type", async () => {
  const args = {
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret",
    fetchImpl: async () => new Response("denied", { status: 401, headers: { "content-type": "text/plain" } })
  };
  await assert.rejects(() => exchangeGoogleAuthorizationCode(args), /GOOGLE_TOKEN_EXCHANGE_FAILED/);
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...args,
    fetchImpl: async () => new Response("{}", { status: 200, headers: { "content-type": "text/plain" } })
  }), /GOOGLE_TOKEN_EXCHANGE_FAILED/);
});

test("Google token exchange cancels rejected response bodies", async () => {
  let canceled = false;
  const body = new ReadableStream({
    cancel() { canceled = true; }
  });
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret",
    fetchImpl: async () => new Response(body, {
      status: 401, headers: { "content-type": "text/plain" }
    })
  }), /GOOGLE_TOKEN_EXCHANGE_FAILED/);
  assert.equal(canceled, true);
});

test("Google token exchange absorbs rejected cancellation promises", async () => {
  const body = new ReadableStream({
    cancel() { return Promise.reject(new Error("cancel rejected")); }
  });
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret",
    fetchImpl: async () => new Response(body, {
      status: 401, headers: { "content-type": "text/plain" }
    })
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED");
});

test("Google token exchange deadline covers a stalled response body", async () => {
  let canceled = false;
  const body = new ReadableStream({
    start() {},
    cancel() { canceled = true; }
  });
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret", timeoutMs: 10,
    fetchImpl: async () => new Response(body, {
      status: 200, headers: { "content-type": "application/json" }
    })
  }), /GOOGLE_TOKEN_EXCHANGE_FAILED/);
  assert.equal(canceled, true);
});

test("Google token exchange rejects malformed and oversized JSON without exposing response content", async () => {
  const base = {
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret"
  };
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async () => new Response("{", {
      status: 200, headers: { "content-type": "application/json" }
    })
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED" && !error.message.includes("secret"));
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, maxResponseBytes: 64,
    fetchImpl: async () => new Response(JSON.stringify({
      id_token: "valid-token", padding: "x".repeat(200)
    }), { status: 200, headers: { "content-type": "application/json" } })
  }), /GOOGLE_TOKEN_EXCHANGE_FAILED/);
});

test("Google token exchange rejects redirects, timeouts and network errors with fixed errors", async () => {
  const base = {
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret"
  };
  let observedRedirect;
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async (_url, init) => {
      observedRedirect = init.redirect;
      throw new TypeError("redirect blocked with secret response");
    }
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED");
  assert.equal(observedRedirect, "manual");
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, timeoutMs: 1,
    fetchImpl: async (_url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("secret timeout details")));
    })
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED");
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async () => { throw new Error("secret network detail"); }
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED");
});

test("Google token exchange keeps public errors generic while attaching safe network and provider diagnostics", async () => {
  const base = {
    code: "code", verifier: "v".repeat(43),
    redirectUri: "https://preview.example.test/auth/google/callback",
    clientId: "client", clientSecret: "secret"
  };
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async () => { throw new TypeError("network failure containing secret"); }
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED" && error.diagnosticCode === "network_type_error");
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async () => { throw new TypeError("fetch failed"); }
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED" && error.diagnosticCode === "network_fetch_failed");
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async () => new Response(JSON.stringify({ error: "invalid_client" }), {
      status: 401, headers: { "content-type": "application/json" }
    })
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_INVALID_CLIENT" && error.diagnosticCode === "provider_invalid_client");
  await assert.rejects(() => exchangeGoogleAuthorizationCode({
    ...base, fetchImpl: async () => new Response("denied", { status: 503, headers: { "content-type": "text/plain" } })
  }), error => error.message === "GOOGLE_TOKEN_EXCHANGE_FAILED" && error.diagnosticCode === "http_status_503");
});


test("Google token endpoint probe confirms network reachability using an empty credential-free POST", async () => {
  let observed;
  const result = await probeGoogleTokenEndpoint({ fetchImpl: async (url, init) => {
    observed = { url, init };
    return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400, headers: { "content-type": "application/json" } });
  } });
  assert.deepEqual(result, { reachable: true, status: 400 });
  assert.equal(observed.url, "https://oauth2.googleapis.com/token");
  assert.equal(observed.init.method, "POST");
  assert.equal(observed.init.body, "");
  assert.equal(observed.init.redirect, "manual");
});

test("Google token endpoint probe returns only an allowlisted network error category", async () => {
  const result = await probeGoogleTokenEndpoint({ fetchImpl: async () => {
    const error = new TypeError("private transport details");
    error.cause = { code: "ECONNRESET", message: "do not expose" };
    throw error;
  } });
  assert.deepEqual(result, { reachable: false, code: "network_econnreset" });
});

test("Google token endpoint probe classifies a safe DNS cause without exposing provider error text", async () => {
  const result = await probeGoogleTokenEndpoint({ fetchImpl: async () => {
    const error = new TypeError("fetch failed");
    error.cause = new Error("getaddrinfo ENOTFOUND oauth2.googleapis.com");
    throw error;
  } });
  assert.deepEqual(result, { reachable: false, code: "network_enotfound" });
});
