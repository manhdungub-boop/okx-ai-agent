import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/okx-demo-worker.js";
import { createGoogleReviewerOAuthHandler } from "../src/google-reviewer-oauth-handler.js";
import { createOkxDemoExecutionLedgerRpcClass } from "../src/okx-demo-execution-durable-object.js";
import { createOkxDemoExecutionClient } from "../src/okx-demo-execution-client.js";
import { createOkxDemoOrderReconciler } from "../src/okx-demo-order-reconciler.js";

const ORIGIN = "https://preview.example.test";
const SESSION_SECRET = "s".repeat(43);
const FINGERPRINT = "a".repeat(64);

function sqliteStorage(db) {
  return {
    sql: {
      exec(query, ...bindings) {
        const statement = db.prepare(query);
        if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return { toArray: () => statement.all(...bindings) };
        statement.run(...bindings);
        return { toArray: () => [] };
      }
    },
    transactionSync(callback) {
      db.exec("BEGIN IMMEDIATE");
      try { const result = callback(); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
  };
}

async function hashHex(purpose, value) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(purpose + ":v1:" + value)
  );
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

class IntegrationLedger {
  constructor() { this.approvals = []; this.submissions = []; }
  createIntent(input) { return input; }
  approveIntent(input) { this.approvals.push(input); return { approved: true, reviewer: input.reviewer }; }
  rejectIntent(input) { return { rejected: true, reviewer: input.reviewer }; }
  getIntent() { return null; }
  getEvents() { return []; }
  claimSubmission(input) { this.submissions.push(input); return { claimed: false }; }
  recordSubmissionOutcome() { return { recorded: true }; }
  recordReconciliation() { return { recorded: true }; }
  freezeScope() { return { frozen: true }; }
  deferReconciliation() { return { deferred: true }; }
  getNextReconciliationAt() { return null; }
  getInitialEquityBaseline() { return null; }
  getImportCheckpoint() { return null; }
  getStrategyImportStreams() { return []; }
}

async function harness() {
  const db = new DatabaseSync(":memory:");
  const storage = sqliteStorage(db);
  const env = {
    OKX_DEMO_MODE: "demo",
    OKX_DEMO_EXECUTION_ENABLED: "true",
    OKX_DEMO_ORDER_WRITES_ENABLED: "true",
    OKX_DEMO_API_KEY: "demo-key-not-real",
    OKX_DEMO_SECRET_KEY: "demo-secret-not-real",
    OKX_DEMO_PASSPHRASE: "demo-passphrase-not-real",
    OKX_DEMO_EXECUTION_SCOPE_ID: "integration-demo-scope",
    OKX_DEMO_PREVIEW_ORIGIN: ORIGIN,
    GOOGLE_OAUTH_CLIENT_ID: "preview-client-id.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "preview-client-secret-not-real",
    GOOGLE_REVIEWER_SUBJECTS: "integration-reviewer-subject"
  };
  const Rpc = createOkxDemoExecutionLedgerRpcClass(class { constructor() {} }, IntegrationLedger);
  const durableObject = new Rpc({ storage }, env);
  let exchangeOrderPosts = 0;
  let networkCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    networkCalls++;
    if (url === "https://openapi.okx.com/api/v5/trade/order" && init.method === "POST") {
      exchangeOrderPosts++;
    }
    throw new Error("unexpected network call");
  };
  env.OKX_DEMO_EXECUTION_LEDGER = {
    idFromName(name) { assert.equal(name, "okx-demo-execution-v1:integration-demo-scope"); return "integration-do"; },
    get(id) { assert.equal(id, "integration-do"); return durableObject; }
  };
  return {
    env, durableObject, db, fetchImpl,
    get exchangeOrderPosts() { return exchangeOrderPosts; },
    get networkCalls() { return networkCalls; }
  };
}

async function seedSession(h, { expired = false, revoked = false } = {}) {
  const now = expired ? Date.now() - 10_000 : Date.now();
  const sessionHash = await hashHex("okx-google-reviewer-session", SESSION_SECRET);
  await h.durableObject.createReviewerSession({
    sessionHash, subject: "integration-reviewer-subject", createdAt: now, now,
    absoluteExpiresAt: now + 60 * 60 * 1000,
    idleExpiresAt: expired ? now + 1_000 : now + 30 * 60 * 1000
  });
  if (revoked) await h.durableObject.revokeReviewerSession({ sessionHash, now: Date.now() });
  return hashHex("okx-google-reviewer-csrf", SESSION_SECRET);
}

function apiRequest(path, { session = false, csrf = null, origin = ORIGIN, bearer = false, method = "POST" } = {}) {
  const headers = {
    origin,
    "content-type": "application/json"
  };
  if (session) {
    headers.cookie = "__Host-okx_reviewer_session=" + SESSION_SECRET;
    if (csrf !== null) headers.cookie += "; __Host-okx_reviewer_csrf=" + csrf;
  }
  if (csrf !== null) headers["x-csrf-token"] = csrf;
  if (bearer) headers.authorization = "Bearer forged-google-id-token";
  const body = path.endsWith("/approve")
    ? { fingerprint: FINGERPRINT, confirmationPhrase: "APPROVE intent-integration" }
    : { fingerprint: FINGERPRINT };
  return new Request(ORIGIN + path, { method, headers, body: JSON.stringify(body) });
}

async function callWorker(h, request) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = h.fetchImpl;
  try { return await worker.fetch(request, h.env); }
  finally { globalThis.fetch = previousFetch; }
}


test("real OAuth handler and SQLite Durable Object allow exactly one concurrent callback, repeatedly", async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const db = new DatabaseSync(":memory:");
    const Rpc = createOkxDemoExecutionLedgerRpcClass(class { constructor() {} }, IntegrationLedger);
    const durableObject = new Rpc(
      { storage: sqliteStorage(db) },
      { OKX_DEMO_EXECUTION_SCOPE_ID: "oauth-race-scope-" + attempt,
        GOOGLE_REVIEWER_SUBJECTS: "integration-reviewer-subject" }
    );
    let exchanges = 0;
    const oauth = createGoogleReviewerOAuthHandler({
      env: {
        OKX_DEMO_PREVIEW_ORIGIN: ORIGIN,
        GOOGLE_OAUTH_CLIENT_ID: "preview-client-id.apps.googleusercontent.com",
        GOOGLE_OAUTH_CLIENT_SECRET: "preview-client-secret-not-real"
      },
      executionLedger: durableObject,
      authenticateGoogle: async (request, { expectedNonce } = {}) => {
        assert.equal(request.headers.get("authorization"), "Bearer signed-id-token");
        assert.match(expectedNonce, /^[A-Za-z0-9._~-]{16,256}$/);
        return { subject: "integration-reviewer-subject", roles: ["reviewer"] };
      },
      fetchImpl: async url => {
        assert.equal(url, "https://oauth2.googleapis.com/token");
        exchanges++;
        return new Response(JSON.stringify({ id_token: "signed-id-token" }), {
          status: 200, headers: { "content-type": "application/json" }
        });
      },
      cryptoProvider: globalThis.crypto,
      clock: () => 1_800_000_000_000 + attempt
    });
    const started = await oauth(new Request(ORIGIN + "/auth/google/start", { headers: { "cf-connecting-ip": "203.0.113.10" } }));
    const location = new URL(started.headers.get("location"));
    const txCookie = (started.headers.get("set-cookie") || "").match(/__Host-okx_oauth_tx=([^;]+)/)?.[1];
    assert.ok(txCookie);
    const callbackUrl = ORIGIN + "/auth/google/callback?code=auth-code&state=" +
      encodeURIComponent(location.searchParams.get("state"));
    const callbackRequest = () => new Request(callbackUrl, {
      headers: { cookie: "__Host-okx_oauth_tx=" + txCookie }
    });
    const responses = await Promise.all([oauth(callbackRequest()), oauth(callbackRequest())]);
    assert.deepEqual(responses.map(response => response.status).sort(), [302, 400]);
    assert.equal(exchanges, 1);
    const success = responses.find(response => response.status === 302);
    const sessionSecret = (success.headers.get("set-cookie") || "")
      .match(/__Host-okx_reviewer_session=([^;]+)/)?.[1];
    assert.ok(sessionSecret);
    const sessionHash = await hashHex("okx-google-reviewer-session", sessionSecret);
    const principal = await durableObject.resolveReviewerSession({
      sessionHash, now: 1_800_000_000_000 + attempt
    });
    assert.equal(principal.subject, "integration-reviewer-subject");
    db.close();
  }
});


test("ambiguous Demo order POST is marked UNKNOWN, reconciled read-only, and never retried", async () => {
  const now = 1_800_000_000_000;
  const proposal = {
    mode: "demo", product: "SWAP", accountScopeId: "scope-integration",
    instrumentId: "BTC-USDT-SWAP", direction: "long", positionMode: "net_mode",
    marginMode: "isolated", orderType: "limit", leverage: 2,
    clientOrderId: "integration-order-1", algoClientOrderId: "integration-algo-1",
    sz: "1", px: "50000", markPrice: "50000",
    slTriggerPx: "49000", tpTriggerPx: "52000",
    contractValue: "0.0001", marketDataTimestamp: now,
    orderBodyJson: JSON.stringify({ instId: "BTC-USDT-SWAP", clOrdId: "integration-order-1" })
  };
  const events = [];
  const intent = { intent_id: "intent-ambiguous", state: "APPROVED",
    fingerprint: FINGERPRINT, proposal };
  const ledger = {
    async getIntent() { return intent; },
    async claimSubmission(input) { events.push(["claim", input]); return {
      claimed: true, state: "SUBMITTING", clOrdId: proposal.clientOrderId
    }; },
    async recordSubmissionOutcome(input) { events.push(["outcome", input]); return { recorded: true }; },
    async deferReconciliation(input) { events.push(["defer", input]); return { deferred: true }; },
    async freezeScope(input) { events.push(["freeze", input]); return { frozen: true }; },
    async recordReconciliation(input) { events.push(["reconciliation", input]); return { recorded: true }; }
  };
  let orderPosts = 0;
  let orderLookups = 0;
  const signedHeaders = {
    "OK-ACCESS-KEY": "fake-demo-key",
    "OK-ACCESS-SIGN": "fake-signature",
    "OK-ACCESS-TIMESTAMP": "2026-12-02T00:00:00.000Z",
    "OK-ACCESS-PASSPHRASE": "fake-demo-passphrase",
    "x-simulated-trading": "1",
    "content-type": "application/json"
  };
  const authority = Object.freeze({ trusted: true });
  const client = createOkxDemoExecutionClient({
    mode: "demo", writeEnabled: true, signerAuthority: authority, ledger,
    signer: { mode: "demo", writeEnabled: true, async signOrder() {
      return { mode: "demo", writeEnabled: true, method: "POST",
        path: "/api/v5/trade/order", body: proposal.orderBodyJson, headers: signedHeaders };
    } },
    getReconciledState: async () => ({
      mode: "demo", readOnly: true, source: "OKX_DEMO_RECONCILIATION",
      accountSnapshotTimestamp: now, openPositions: []
    }),
    getLeverageInfo: async () => ({
      mode: "demo", readOnly: true, source: "OKX_DEMO_PRIVATE_REST",
      data: [{ instId: proposal.instrumentId, mgnMode: "isolated", posSide: "net", lever: "2" }]
    }),
    policy: { maxMarketDataAgeMs: 5_000, maxAggregateExposureUsdt: 50,
      maxConcurrentPositions: 2, maxPositionNotionalUsdt: 25 },
    clock: () => now,
    fetchImpl: async (_url, init) => {
      assert.equal(init.method, "POST");
      orderPosts++;
      throw new Error("simulated connection reset after request start");
    },
    timeoutMs: 500
  });
  const submitted = await client.submitApprovedIntent({
    intentId: "intent-ambiguous", fingerprint: FINGERPRINT
  });
  assert.equal(submitted.status, "UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION");
  assert.equal(orderPosts, 1);
  assert.equal(events.filter(event => event[0] === "outcome" && event[1].outcome === "UNKNOWN").length, 1);

  const reconciler = createOkxDemoOrderReconciler({
    mode: "demo",
    accountClient: {
      async getOrderByClientId(instId, clOrdId) {
        orderLookups++;
        assert.equal(instId, proposal.instrumentId);
        assert.equal(clOrdId, proposal.clientOrderId);
        return { mode: "demo", readOnly: true, source: "OKX_DEMO_PRIVATE_REST", data: [] };
      },
      async getAlgoOrderByClientId() { throw new Error("must not be called when order is not found"); },
      async getPositionsHistory() { throw new Error("must not be called when order is not found"); }
    },
    getRiskState: async () => { throw new Error("must not be called when order is not found"); },
    ledger, clock: () => now, maxSnapshotAgeMs: 5_000
  });
  const reconciled = await reconciler.reconcileIntent("intent-ambiguous");
  assert.equal(reconciled.status, "ORDER_NOT_FOUND_UNRESOLVED");
  assert.equal(orderLookups, 1);
  assert.equal(orderPosts, 1);
  assert.equal(events.filter(event => event[0] === "defer").length, 1);
  assert.equal(events.some(event => event[0] === "freeze"), false);
});

test("real Worker router rejects Bearer-only, missing-CSRF, wrong-Origin, expired and revoked sessions before approval", async () => {
  for (const mode of ["bearer", "missing-csrf", "wrong-csrf", "wrong-origin", "expired", "revoked"]) {
    const h = await harness();
    let csrf = null;
    if (mode !== "bearer") csrf = await seedSession(h, { expired: mode === "expired", revoked: mode === "revoked" });
    let request;
    if (mode === "bearer") {
      request = apiRequest("/api/demo/execution/intents/intent-integration/approve", { bearer: true });
    } else if (mode === "missing-csrf") {
      request = apiRequest("/api/demo/execution/intents/intent-integration/approve", { session: true });
    } else if (mode === "wrong-csrf") {
      request = apiRequest("/api/demo/execution/intents/intent-integration/approve", { session: true, csrf: "f".repeat(64) });
    } else if (mode === "wrong-origin") {
      request = apiRequest("/api/demo/execution/intents/intent-integration/approve", { session: true, csrf, origin: "https://attacker.example" });
    } else {
      request = apiRequest("/api/demo/execution/intents/intent-integration/approve", { session: true, csrf });
    }
    const response = await callWorker(h, request);
    assert.ok([401, 403].includes(response.status), mode + " must fail closed");
    assert.equal(h.durableObject.ledger.approvals.length, 0, mode + " must not reach DO approval");
    assert.equal(h.exchangeOrderPosts, 0, mode + " must not submit an exchange order");
    assert.equal(h.networkCalls, 0, mode + " must not call external APIs");
    h.db.close();
  }
});

test("real Worker router forwards only a valid session to the DO, which independently derives reviewer identity", async () => {
  const h = await harness();
  const csrf = await seedSession(h);
  const response = await callWorker(h, apiRequest(
    "/api/demo/execution/intents/intent-integration/approve",
    { session: true, csrf }
  ));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { approved: true, reviewer: "integration-reviewer-subject" });
  assert.equal(h.durableObject.ledger.approvals.length, 1);
  assert.equal(h.durableObject.ledger.approvals[0].reviewer, "integration-reviewer-subject");
  assert.equal(h.durableObject.ledger.approvals[0].sessionSecret, undefined);
  assert.equal(h.exchangeOrderPosts, 0);
  assert.equal(h.networkCalls, 0);
  h.db.close();
});

test("real Worker router fails closed when the Durable Object session lookup fails", async () => {
  const h = await harness();
  const csrf = await seedSession(h);
  h.durableObject.resolveReviewerSession = async () => { throw new Error("storage failure"); };
  const response = await callWorker(h, apiRequest(
    "/api/demo/execution/intents/intent-integration/approve",
    { session: true, csrf }
  ));
  assert.equal(response.status, 401);
  assert.equal(h.durableObject.ledger.approvals.length, 0);
  assert.equal(h.exchangeOrderPosts, 0);
  assert.equal(h.networkCalls, 0);
  h.db.close();
});

test("real Worker router rejects unauthenticated submit before coordinator or exchange client", async () => {
  const h = await harness();
  const response = await callWorker(h, apiRequest(
    "/api/demo/execution/intents/intent-integration/submit",
    { bearer: true }
  ));
  assert.equal(response.status, 401);
  assert.equal(h.durableObject.ledger.submissions.length, 0);
  assert.equal(h.exchangeOrderPosts, 0);
  assert.equal(h.networkCalls, 0);
  h.db.close();
});


test("Preview Worker runtime completes Google OAuth and logout with execution disabled and no OKX credentials", async () => {
  const db = new DatabaseSync(":memory:");
  const Rpc = createOkxDemoExecutionLedgerRpcClass(class { constructor() {} }, IntegrationLedger);
  const env = {
    OKX_DEMO_MODE: "demo",
    OKX_DEMO_EXECUTION_ENABLED: "false",
    OKX_DEMO_ORDER_WRITES_ENABLED: "false",
    OKX_DEMO_OAUTH_SCOPE_ID: "preview-google-reviewer-oauth",
    OKX_DEMO_PREVIEW_ORIGIN: ORIGIN,
    GOOGLE_OAUTH_CLIENT_ID: "preview-client-id.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "preview-client-secret-not-real",
    GOOGLE_REVIEWER_SUBJECTS: "preview-runtime-reviewer"
  };
  const durableObject = new Rpc({ storage: sqliteStorage(db) }, env);
  env.OKX_DEMO_EXECUTION_LEDGER = {
    idFromName(name) {
      assert.equal(name, "okx-demo-execution-v1:preview-google-reviewer-oauth");
      return "preview-google-reviewer-oauth-do";
    },
    get(id) {
      assert.equal(id, "preview-google-reviewer-oauth-do");
      return durableObject;
    }
  };

  const keyPair = await globalThis.crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const publicJwk = await globalThis.crypto.subtle.exportKey("jwk", keyPair.publicKey);
  Object.assign(publicJwk, { kid: "preview-runtime-test-key", use: "sig", alg: "RS256", key_ops: ["verify"] });

  const previousFetch = globalThis.fetch;
  const externalCalls = [];
  let signedIdToken;
  globalThis.fetch = async (url, init = {}) => {
    externalCalls.push({ url: String(url), method: init.method || "GET" });
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ id_token: signedIdToken }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    throw new Error("unexpected external request");
  };

  try {
    const executionHealth = await worker.fetch(new Request(ORIGIN + "/api/demo/execution/health"), env);
    assert.equal(executionHealth.status, 404);
    assert.equal(await executionHealth.text(), "Not Found");
    const started = await worker.fetch(new Request(ORIGIN + "/auth/google/start", { headers: { "cf-connecting-ip": "203.0.113.11" } }), env);
    assert.equal(started.status, 302);
    const authorizationUrl = new URL(started.headers.get("location"));
    assert.equal(authorizationUrl.origin, "https://accounts.google.com");
    assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
    const state = authorizationUrl.searchParams.get("state");
    const nonce = authorizationUrl.searchParams.get("nonce");
    const txCookie = (started.headers.get("set-cookie") || "").match(/__Host-okx_oauth_tx=([^;]+)/)?.[1];
    assert.ok(state);
    assert.ok(nonce);
    assert.ok(txCookie);

    const b64url = value => Buffer.from(value).toString("base64url");
    const nowSeconds = Math.floor(Date.now() / 1000);
    const encodedHeader = b64url(JSON.stringify({
      alg: "RS256", kid: "preview-runtime-test-key", typ: "JWT"
    }));
    const encodedClaims = b64url(JSON.stringify({
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_OAUTH_CLIENT_ID,
      sub: "preview-runtime-reviewer",
      iat: nowSeconds,
      exp: nowSeconds + 300,
      nonce
    }));
    const signingInput = encodedHeader + "." + encodedClaims;
    const signature = await globalThis.crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(signingInput)
    );
    signedIdToken = signingInput + "." + Buffer.from(signature).toString("base64url");

    const callback = await worker.fetch(new Request(
      ORIGIN + "/auth/google/callback?code=preview-auth-code&state=" + encodeURIComponent(state),
      { headers: { origin: ORIGIN, cookie: "__Host-okx_oauth_tx=" + txCookie } }
    ), env);
    assert.equal(callback.status, 302, JSON.stringify({ calls: externalCalls, body: await callback.clone().text() }));
    const setCookies = callback.headers.getSetCookie?.() || [callback.headers.get("set-cookie") || ""];
    const sessionSecret = setCookies.join(";").match(/__Host-okx_reviewer_session=([^;]+)/)?.[1];
    const csrfToken = setCookies.join(";").match(/__Host-okx_reviewer_csrf=([^;]+)/)?.[1];
    assert.ok(sessionSecret);
    assert.ok(csrfToken);
    const sessionHash = await hashHex("okx-google-reviewer-session", sessionSecret);
    const principal = await durableObject.resolveReviewerSession({
      sessionHash, now: Date.now()
    });
    assert.equal(principal.subject, "preview-runtime-reviewer");

    const logout = await worker.fetch(new Request(ORIGIN + "/auth/logout", {
      method: "POST",
      headers: {
        origin: ORIGIN,
        cookie: "__Host-okx_reviewer_session=" + sessionSecret +
          "; __Host-okx_reviewer_csrf=" + csrfToken,
        "x-csrf-token": csrfToken
      }
    }), env);
    assert.equal(logout.status, 204);
    assert.equal(await durableObject.resolveReviewerSession({
      sessionHash, now: Date.now()
    }), null);
    assert.equal(externalCalls.filter(call => call.url.includes("openapi.okx.com")).length, 0);
    assert.equal(externalCalls.filter(call => call.url === "https://oauth2.googleapis.com/token").length, 1);
    assert.equal(externalCalls.filter(call => call.url === "https://www.googleapis.com/oauth2/v3/certs").length, 1);
  } finally {
    globalThis.fetch = previousFetch;
    db.close();
  }
});


test("Preview Worker preserves existing-session logout when Google OAuth client ID is invalid", async () => {
  const h = await harness();
  h.env.GOOGLE_OAUTH_CLIENT_ID = "pending";
  const csrf = await seedSession(h);
  const unavailable = await callWorker(h, new Request(ORIGIN + "/auth/google/start", {
    headers: { "cf-connecting-ip": "203.0.113.12" }
  }));
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "OAUTH_UNAVAILABLE" });

  const logout = await callWorker(h, new Request(ORIGIN + "/auth/logout", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      cookie: "__Host-okx_reviewer_session=" + SESSION_SECRET +
        "; __Host-okx_reviewer_csrf=" + csrf,
      "x-csrf-token": csrf
    }
  }));
  assert.equal(logout.status, 204);
  assert.equal(h.durableObject.ledger.approvals.length, 0);
  assert.equal(h.exchangeOrderPosts, 0);
  assert.equal(h.networkCalls, 0);
  h.db.close();
});
