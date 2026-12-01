import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/okx-demo-worker.js";
import { createGoogleReviewerOAuthHandler } from "../src/google-reviewer-oauth-handler.js";
import { createOkxDemoExecutionLedgerRpcClass } from "../src/okx-demo-execution-durable-object.js";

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
    const started = await oauth(new Request(ORIGIN + "/auth/google/start"));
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
