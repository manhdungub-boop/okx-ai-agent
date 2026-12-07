import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleReviewerOAuthHandler } from "../src/google-reviewer-oauth-handler.js";

const ORIGIN = "https://preview.example.test";
const CLIENT_ID = "preview-client-id";
const CLIENT_SECRET = "preview-client-secret";

function makeLedger() {
  const transactions = new Map();
  const sessions = new Map();
  const admissions = new Map();
  return {
    transactions, sessions,
    async admitOAuthStart({ now, bucket }) {
      const record = admissions.get(bucket);
      if (!record || now >= record.windowStartedAt + 600000) {
        admissions.set(bucket, { windowStartedAt: now, count: 1 });
        return { allowed: true, retryAt: now + 600000 };
      }
      if (record.count >= 5) return { allowed: false, retryAt: record.windowStartedAt + 600000 };
      record.count += 1;
      return { allowed: true, retryAt: record.windowStartedAt + 600000 };
    },
    async createOAuthTransaction(input) {
      if (transactions.has(input.stateHash)) throw new Error("OAUTH_TRANSACTION_ALREADY_EXISTS");
      transactions.set(input.stateHash, { ...input });
      return { created: true };
    },
    async consumeOAuthTransaction(input) {
      const value = transactions.get(input.stateHash);
      if (!value || value.cookieHash !== input.cookieHash) return null;
      transactions.delete(input.stateHash);
      if (input.now >= value.expiresAt) return null;
      return {
        nonce: value.nonce, codeVerifier: value.codeVerifier,
        redirectUri: value.redirectUri, expiresAt: value.expiresAt
      };
    },
    async createReviewerSession(input) {
      sessions.set(input.sessionHash, { ...input, revokedAt: null });
      return { created: true };
    },
    async resolveReviewerSession(input) {
      const value = sessions.get(input.sessionHash);
      if (!value || value.revokedAt !== null || input.now >= value.idleExpiresAt ||
          input.now >= value.absoluteExpiresAt) return null;
      return value;
    },
    async touchReviewerSession(input) {
      const value = sessions.get(input.sessionHash);
      if (!value || value.revokedAt !== null || input.now >= value.idleExpiresAt ||
          input.now >= value.absoluteExpiresAt) return null;
      value.idleExpiresAt = Math.min(input.idleExpiresAt, value.absoluteExpiresAt);
      return value;
    },
    async revokeReviewerSession(input) {
      const value = sessions.get(input.sessionHash);
      if (!value) return { revoked: false };
      value.revokedAt = input.now;
      return { revoked: true };
    }
  };
}

function cookieValue(headers, name) {
  const raw = headers.get("set-cookie") || "";
  const match = raw.match(new RegExp("(?:^|,\\s*)" + name + "=([^;]+)"));
  return match?.[1] || null;
}

function makeHarness({ clock = () => 1_800_000_000_000, authResult = true, nonceMatches = true,
  subDiagnosticEnabled = false, diagnosticEmail = "owner@example.com", authError = null, fetchImpl: fetchOverride = null } = {}) {
  const ledger = makeLedger();
  const exchangeCalls = [];
  let observedNonce = null;
  const authenticateGoogle = async (_request, options = {}) => {
    observedNonce = options.expectedNonce;
    if (authError) throw new Error(authError);
    if (authResult !== true || !nonceMatches || typeof options.expectedNonce !== "string") return null;
    if (options.diagnosticEmail !== undefined) {
      if (options.diagnosticEmail !== diagnosticEmail) return null;
      return { subject: "google-subject-123", roles: [], diagnostic: true };
    }
    return { subject: "google-subject-123", roles: ["reviewer"] };
  };
  const fetchImpl = fetchOverride || (async (url, init) => {
    exchangeCalls.push({ url, init });
    return new Response(JSON.stringify({ id_token: "signed-google-id-token" }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  });
  const env = {
    OKX_DEMO_PREVIEW_ORIGIN: ORIGIN,
    GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
    GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED: subDiagnosticEnabled ? "true" : "false",
    OKX_DEMO_ACCESS_REVIEWER_EMAIL: diagnosticEmail
  };
  const handler = createGoogleReviewerOAuthHandler({
    env,
    executionLedger: ledger,
    authenticateGoogle,
    fetchImpl,
    cryptoProvider: globalThis.crypto,
    clock
  });
  return { handler, ledger, exchangeCalls, clock, env, get observedNonce() { return observedNonce; } };
}

async function startLogin(handler) {
  const response = await handler(new Request(ORIGIN + "/auth/google/start", { headers: { "cf-connecting-ip": "192.0.2.10" } }));
  const location = new URL(response.headers.get("location"));
  return {
    response, location,
    transactionCookie: cookieValue(response.headers, "__Host-okx_oauth_tx")
  };
}

async function startSubDiagnostic(handler) {
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/start", {
    headers: { "cf-connecting-ip": "192.0.2.10" }
  }));
  const location = response.status === 302 ? new URL(response.headers.get("location")) : null;
  return {
    response, location,
    transactionCookie: cookieValue(response.headers, "__Host-okx_sub_diagnostic_tx")
  };
}

test("Google sub diagnostic is disabled by default", async () => {
  const { handler, ledger } = makeHarness();
  const result = await startSubDiagnostic(handler);
  assert.equal(result.response.status, 404);
  assert.equal(ledger.transactions.size, 0);
});

test("Google sub diagnostic uses PKCE and a separate host-only transaction cookie", async () => {
  const { handler, ledger } = makeHarness({ subDiagnosticEnabled: true });
  const { response, location, transactionCookie } = await startSubDiagnostic(handler);
  assert.equal(response.status, 302);
  assert.equal(location.origin, "https://accounts.google.com");
  assert.equal(location.searchParams.get("redirect_uri"), ORIGIN + "/auth/google/callback");
  assert.equal(location.searchParams.get("scope"), "openid email");
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.ok(transactionCookie);
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /Secure/);
  assert.match(response.headers.get("set-cookie"), /SameSite=Lax/);
  assert.doesNotMatch(response.headers.get("set-cookie"), /__Host-okx_oauth_tx=/);
  assert.equal(ledger.transactions.size, 1);
});

test("Google sub diagnostic returns only the verified subject and creates no reviewer session", async () => {
  const { handler, ledger, exchangeCalls } = makeHarness({ subDiagnosticEnabled: true });
  const start = await startSubDiagnostic(handler);
  const state = start.location.searchParams.get("state");
  const callback = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_sub_diagnostic_tx=" + start.transactionCookie } }
  ));
  assert.equal(callback.status, 200);
  assert.deepEqual(await callback.json(), { sub: "google-subject-123" });
  assert.equal(callback.headers.get("cache-control"), "no-store, max-age=0");
  assert.match(callback.headers.get("set-cookie"), /__Host-okx_sub_diagnostic_tx=; Path=\/; Max-Age=0; Secure; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(callback.headers.get("set-cookie"), /reviewer_session|reviewer_csrf/);
  assert.equal(ledger.sessions.size, 0);
  assert.equal(ledger.transactions.size, 0);
  assert.equal(exchangeCalls.length, 1);
});

test("Google sub diagnostic stops if its opt-in flag is disabled before callback", async () => {
  const { handler, ledger, exchangeCalls, env } = makeHarness({ subDiagnosticEnabled: true });
  const start = await startSubDiagnostic(handler);
  const state = start.location.searchParams.get("state");
  env.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED = "false";
  const callback = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_sub_diagnostic_tx=" + start.transactionCookie } }
  ));
  assert.equal(callback.status, 404);
  assert.equal(ledger.transactions.size, 0);
  assert.equal(ledger.sessions.size, 0);
  assert.equal(exchangeCalls.length, 0);
});

test("Google sub diagnostic exposes only allowlisted JWKS failure categories", async () => {
  const { handler, ledger } = makeHarness({ subDiagnosticEnabled: true, authError: "GOOGLE_JWKS_UNAVAILABLE" });
  const start = await startSubDiagnostic(handler);
  const state = start.location.searchParams.get("state");
  const callback = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_sub_diagnostic_tx=" + start.transactionCookie } }
  ));
  assert.equal(callback.status, 401);
  assert.deepEqual(await callback.json(), {
    error: "GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED",
    stage: "google_id_token_verification:google_jwks_unavailable"
  });
  assert.equal(ledger.sessions.size, 0);
  assert.equal(ledger.transactions.size, 0);
});

test("Google sub diagnostic rejects an unverified identity and creates no session", async () =>{
  const { handler, ledger } = makeHarness({ subDiagnosticEnabled: true, authResult: false });
  const start = await startSubDiagnostic(handler);
  const state = start.location.searchParams.get("state");
  const callback = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_sub_diagnostic_tx=" + start.transactionCookie } }
  ));
  assert.equal(callback.status, 401);
  assert.equal(ledger.sessions.size, 0);
});

test("OAuth start uses fixed origin/callback, PKCE S256 and a host-only transaction cookie", async () => {
  const { handler, ledger } = makeHarness();
  const { response, location, transactionCookie } = await startLogin(handler);
  assert.equal(response.status, 302);
  assert.equal(location.origin, "https://accounts.google.com");
  assert.equal(location.pathname, "/o/oauth2/v2/auth");
  assert.equal(location.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(location.searchParams.get("redirect_uri"), ORIGIN + "/auth/google/callback");
  assert.equal(location.searchParams.get("response_type"), "code");
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.match(location.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
  assert.ok(transactionCookie);
  const setCookie = response.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\//);
  assert.doesNotMatch(setCookie, /Domain=/i);
  assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(response.headers.get("pragma"), "no-cache");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(ledger.transactions.size, 1);
});

test("OAuth handler remains constructible without the OAuth client secret and rejects sign-in before storage", async () => {
  const ledger = makeLedger();
  const handler = createGoogleReviewerOAuthHandler({
    env: { OKX_DEMO_PREVIEW_ORIGIN: ORIGIN, GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID },
    executionLedger: ledger,
    authenticateGoogle: async () => ({ subject: "google-subject-123", roles: ["reviewer"] }),
    fetchImpl: async () => new Response("{}"),
    cryptoProvider: globalThis.crypto,
    clock: () => 1_800_000_000_000
  });
  const response = await handler(new Request(ORIGIN + "/auth/google/start", { headers: { "cf-connecting-ip": "192.0.2.10" } }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "OAUTH_UNAVAILABLE");
  assert.equal(ledger.transactions.size, 0);
});

test("OAuth handler construction tolerates missing OAuth deployment config and fails only auth routes", async () => {
  const ledger = makeLedger();
  const handler = createGoogleReviewerOAuthHandler({
    env: { GOOGLE_REVIEWER_SUBJECTS: "reviewer-a" },
    executionLedger: ledger,
    authenticateGoogle: async () => null,
    fetchImpl: async () => new Response("{}"),
    cryptoProvider: globalThis.crypto,
    clock: () => 1_800_000_000_000
  });
  const response = await handler(new Request("https://preview.example.test/auth/google/start"));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "OAUTH_UNAVAILABLE");
  assert.equal(ledger.transactions.size, 0);
});

test("OAuth start fails closed without the trusted Cloudflare edge client address", async () => {
  const { handler, ledger } = makeHarness();
  const response = await handler(new Request(ORIGIN + "/auth/google/start"));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "OAUTH_UNAVAILABLE");
  assert.equal(ledger.transactions.size, 0);
});

test("OAuth start admission isolates each Cloudflare client and caps it at five per ten minutes", async () => {
  const { handler, ledger } = makeHarness();
  const responses = [];
  for (let index = 0; index < 6; index += 1) {
    responses.push(await handler(new Request(ORIGIN + "/auth/google/start", {
      headers: { "cf-connecting-ip": "192.0.2.10" }
    })));
  }
  assert.equal(responses.slice(0, 5).every(response => response.status === 302), true);
  assert.equal(responses[5].status, 429);
  assert.equal(responses[5].headers.get("retry-after"), "600");
  assert.equal((await responses[5].json()).error, "OAUTH_RATE_LIMITED");
  const otherClient = await handler(new Request(ORIGIN + "/auth/google/start", {
    headers: { "cf-connecting-ip": "198.51.100.20" }
  }));
  assert.equal(otherClient.status, 302);
  assert.equal(ledger.transactions.size, 6);
});

test("OAuth callback consumes the transaction, validates its nonce and creates an opaque session", async () => {
  const harness = makeHarness();
  const { handler, ledger, exchangeCalls, clock } = harness;
  const start = await startLogin(handler);
  const state = start.location.searchParams.get("state");
  const callback = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state) +
      "&scope=openid%20email&authuser=0&hd=example.test&prompt=consent&future_field=ignored",
    { headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie } }
  ));
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get("location"), ORIGIN + "/");
  assert.equal(exchangeCalls.length, 1);
  assert.match(harness.observedNonce, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(harness.observedNonce, start.location.searchParams.get("nonce"));
  assert.equal(exchangeCalls[0].url, "https://oauth2.googleapis.com/token");
  assert.equal(new URLSearchParams(exchangeCalls[0].init.body).get("code_verifier") !== null, true);
  assert.equal(ledger.transactions.size, 0);
  assert.equal(ledger.sessions.size, 1);
  const sessionCookie = cookieValue(callback.headers, "__Host-okx_reviewer_session");
  const csrfCookie = cookieValue(callback.headers, "__Host-okx_reviewer_csrf");
  assert.ok(sessionCookie);
  assert.ok(csrfCookie);
  const cookies = callback.headers.get("set-cookie");
  assert.match(cookies, /__Host-okx_reviewer_session=.*; Path=\/; Max-Age=43200; Secure; HttpOnly; SameSite=Lax/);
  assert.match(cookies, /__Host-okx_reviewer_csrf=.*; Path=\/; Max-Age=43200; Secure; SameSite=Strict/);
  assert.match(cookies, /__Host-okx_oauth_tx=; Path=\/; Max-Age=0; Secure; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(cookies, /Domain=/i);
  assert.equal(callback.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(callback.headers.get("pragma"), "no-cache");
  assert.equal([...ledger.sessions.values()][0].subject, "google-subject-123");
  assert.equal([...ledger.sessions.values()][0].absoluteExpiresAt, clock() + 12 * 60 * 60 * 1000);
});

test("OAuth callback replay is rejected before a second token exchange", async () => {
  const { handler, exchangeCalls } = makeHarness();
  const start = await startLogin(handler);
  const state = start.location.searchParams.get("state");
  const url = ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state);
  const request = () => new Request(url, {
    headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie }
  });
  assert.equal((await handler(request())).status, 302);
  assert.equal((await handler(request())).status, 400);
  assert.equal(exchangeCalls.length, 1);
});

test("simultaneous callback replay has exactly one successful consumer", async () => {
  const { handler, exchangeCalls, ledger } = makeHarness();
  const start = await startLogin(handler);
  const state = start.location.searchParams.get("state");
  const callbackRequest = () => new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie } }
  );
  const responses = await Promise.all([handler(callbackRequest()), handler(callbackRequest())]);
  assert.deepEqual(responses.map(response => response.status).sort(), [302, 400]);
  assert.equal(exchangeCalls.length, 1);
  assert.equal(ledger.sessions.size, 1);
});

test("callback rejects nonce mismatch or an unapproved reviewer without creating a session", async () => {
  for (const options of [{ nonceMatches: false }, { authResult: false }]) {
    const { handler, ledger } = makeHarness(options);
    const start = await startLogin(handler);
    const state = start.location.searchParams.get("state");
    const response = await handler(new Request(
      ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
      { headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie } }
    ));
    assert.equal(response.status, 401);
    assert.equal(ledger.sessions.size, 0);
  }
});

test("OAuth callback rejects wrong origin, missing cookie and duplicate parameters without exchange", async () => {
  const { handler, exchangeCalls } = makeHarness();
  assert.equal((await handler(new Request("https://evil.example/auth/google/start"))).status, 403);
  const start = await startLogin(handler);
  const state = start.location.searchParams.get("state");
  const missingCookie = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state)
  ));
  assert.equal(missingCookie.status, 400);
  const duplicateState = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state) +
    "&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie } }
  ));
  assert.equal(duplicateState.status, 400);
  const duplicateCode = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&code=second-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie } }
  ));
  assert.equal(duplicateCode.status, 400);
  assert.equal(exchangeCalls.length, 0);
});

test("logout requires same Origin and session-bound double-submit CSRF then revokes session", async () => {
  const { handler, ledger } = makeHarness();
  const start = await startLogin(handler);
  const state = start.location.searchParams.get("state");
  const callback = await handler(new Request(
    ORIGIN + "/auth/google/callback?code=auth-code&state=" + encodeURIComponent(state),
    { headers: { cookie: "__Host-okx_oauth_tx=" + start.transactionCookie } }
  ));
  const session = cookieValue(callback.headers, "__Host-okx_reviewer_session");
  const csrf = cookieValue(callback.headers, "__Host-okx_reviewer_csrf");
  const cookies = "__Host-okx_reviewer_session=" + session + "; __Host-okx_reviewer_csrf=" + csrf;
  const denied = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST", headers: { origin: "https://evil.example", cookie: cookies, "x-csrf-token": csrf }
  }));
  assert.equal(denied.status, 403);
  const missingCsrf = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST", headers: { origin: ORIGIN, cookie: cookies }
  }));
  assert.equal(missingCsrf.status, 403);
  const duplicateCsrf = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      cookie: cookies + "; __Host-okx_reviewer_csrf=" + csrf,
      "x-csrf-token": csrf
    }
  }));
  assert.equal(duplicateCsrf.status, 403);
  const unexpectedBody = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST",
    headers: { origin: ORIGIN, cookie: cookies, "x-csrf-token": csrf },
    body: "unexpected"
  }));
  assert.equal(unexpectedBody.status, 400);
  assert.equal([...ledger.sessions.values()][0].revokedAt, null);
  const accepted = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST", headers: { origin: ORIGIN, cookie: cookies, "x-csrf-token": csrf }
  }));
  assert.equal(accepted.status, 204);
  assert.equal([...ledger.sessions.values()][0].revokedAt !== null, true);
  assert.match(accepted.headers.get("set-cookie"), /Max-Age=0/);
  const repeated = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST", headers: { origin: ORIGIN, cookie: cookies, "x-csrf-token": csrf }
  }));
  assert.equal(repeated.status, 204);
  const alreadyLoggedOut = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST", headers: { origin: ORIGIN }
  }));
  assert.equal(alreadyLoggedOut.status, 204);
  ledger.sessions.clear();
  const afterExpiryCleanup = await handler(new Request(ORIGIN + "/auth/logout", {
    method: "POST", headers: { origin: ORIGIN, cookie: cookies, "x-csrf-token": csrf }
  }));
  assert.equal(afterExpiryCleanup.status, 204);
  assert.match(afterExpiryCleanup.headers.get("set-cookie"), /Max-Age=0/);
});

test("unknown paths are not captured by the OAuth handler", async () => {
  const { handler } = makeHarness();
  assert.equal(await handler(new Request(ORIGIN + "/unrelated")), null);
  assert.equal(await handler(new Request(ORIGIN + "/auth/google/start", { method: "POST" })), null);
});


test("Google JWKS diagnostic is disabled unless the one-time Preview flag is enabled", async () => {
  const { handler } = makeHarness();
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/jwks", { headers: { "cf-connecting-ip": "192.0.2.20" } }));
  assert.equal(response.status, 404);
});

test("Google JWKS diagnostic probes the fixed trust URL and returns metadata only", async () => {
  let observed;
  const { handler } = makeHarness({ subDiagnosticEnabled: true, fetchImpl: async (url, init) => {
    observed = { url, init };
    return new Response(JSON.stringify({ keys: [{ kid: "not-returned", kty: "RSA", n: "private-key-material-must-not-leak", e: "AQAB" }] }), {
      status: 200, headers: { "content-type": "application/json", "cf-cache-status": "HIT", age: "30" }
    });
  } });
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/jwks", { headers: { "cf-connecting-ip": "192.0.2.21" } }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, { reachable: true, status: 200, contentType: "application/json", cfCacheStatus: "HIT", age: "30", bodyReadable: true, bodyBytes: result.bodyBytes, jsonShapeValid: true, keyCount: 1 });
  assert.equal(typeof result.bodyBytes, "number");
  assert.equal(JSON.stringify(result).includes("private-key-material"), false);
  assert.equal(observed.url, "https://www.googleapis.com/oauth2/v3/certs");
  assert.equal(observed.init.method, "GET");
  assert.equal(observed.init.redirect, "manual");
});

test("Google JWKS diagnostic inspects redirects without following or exposing query values", async () => {
  let observed;
  const { handler } = makeHarness({ subDiagnosticEnabled: true, fetchImpl: async (url, init) => {
    observed = { url, init };
    return new Response(null, { status: 302, headers: { location: "https://oauth2.googleapis.com/oauth2/v3/certs?private=value" } });
  } });
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/jwks", { headers: { "cf-connecting-ip": "192.0.2.24" } }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, { reachable: false, code: "redirect_observed", status: 302, redirectHost: "oauth2.googleapis.com", redirectPath: "/oauth2/v3/certs" });
  assert.equal(observed.init.redirect, "manual");
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("Google JWKS diagnostic returns a safe network failure category", async () => {
  const { handler } = makeHarness({ subDiagnosticEnabled: true, fetchImpl: async () => { throw new TypeError("private transport detail"); } });
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/jwks", { headers: { "cf-connecting-ip": "192.0.2.22" } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reachable: false, code: "network_error", reason: "type_error" });
});

test("Google JWKS diagnostic classifies transport causes without exposing raw error details", async () => {
  const { handler } = makeHarness({ subDiagnosticEnabled: true, fetchImpl: async () => {
    const error = new TypeError("private transport details");
    error.cause = { code: "ECONNRESET", message: "must not leak" };
    throw error;
  } });
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/jwks", { headers: { "cf-connecting-ip": "192.0.2.23" } }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, { reachable: false, code: "network_error", reason: "connection_error" });
  assert.equal(JSON.stringify(result).includes("must not leak"), false);
});

test("Google connectivity diagnostic is disabled unless the one-time Preview flag is enabled", async () => {
  const { handler } = makeHarness();
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/connectivity", { headers: { "cf-connecting-ip": "192.0.2.10" } }));
  assert.equal(response.status, 404);
});

test("Google connectivity diagnostic probes the token endpoint without sending OAuth credentials", async () => {
  let observed;
  const { handler } = makeHarness({ subDiagnosticEnabled: true, fetchImpl: async (url, init) => {
    observed = { url, init };
    return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400, headers: { "content-type": "application/json" } });
  } });
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/connectivity", { headers: { "cf-connecting-ip": "192.0.2.11" } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reachable: true, status: 400 });
  assert.equal(observed.url, "https://oauth2.googleapis.com/token");
  assert.equal(observed.init.body, "");
  assert.equal(observed.init.method, "POST");
});

test("Google connectivity diagnostic returns safe network failure details in a successful diagnostic response", async () => {
  const { handler } = makeHarness({ subDiagnosticEnabled: true, fetchImpl: async () => {
    const error = new TypeError("private transport details");
    error.cause = { code: "ECONNRESET", message: "must not leak" };
    throw error;
  } });
  const response = await handler(new Request(ORIGIN + "/auth/google/sub-diagnostic/connectivity", { headers: { "cf-connecting-ip": "192.0.2.12" } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reachable: false, code: "network_econnreset" });
});
