import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createOkxDemoExecutionLedgerRpcClass } from "../src/okx-demo-execution-durable-object.js";

const STATE_HASH = "a".repeat(64);
const COOKIE_HASH = "b".repeat(64);
const SESSION_HASH = "c".repeat(64);

function createHarness({ failTransactions = false } = {}) {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: {
      exec(query, ...bindings) {
        const statement = db.prepare(query);
        if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) {
          return { toArray: () => statement.all(...bindings) };
        }
        statement.run(...bindings);
        return { toArray: () => [] };
      }
    },
    transactionSync(callback) {
      if (failTransactions) throw new Error("storage unavailable");
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = callback();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  };
  class Base { constructor() {} }
  class LedgerStub { constructor() {} }
  const Rpc = createOkxDemoExecutionLedgerRpcClass(Base, LedgerStub, () => 1_600);
  const instance = new Rpc({ storage }, { OKX_DEMO_EXECUTION_SCOPE_ID: "oauth-test-scope", GOOGLE_REVIEWER_SUBJECTS: "google-subject-123" });
  return { instance, db };
}

const transaction = overrides => ({
  stateHash: STATE_HASH,
  cookieHash: COOKIE_HASH,
  nonce: "n".repeat(24),
  codeVerifier: "v".repeat(43),
  redirectUri: "https://preview.example.test/auth/google/callback",
  expiresAt: 2_000,
  now: 1_000,
  ...overrides
});

const session = overrides => ({
  sessionHash: SESSION_HASH,
  subject: "google-subject-123",
  createdAt: 1_000,
  absoluteExpiresAt: 10_000,
  idleExpiresAt: 2_000,
  now: 1_000,
  ...overrides
});

test("OAuth transaction is consumed exactly once and returns its bound PKCE material", async () => {
  const { instance } = createHarness();
  await instance.createOAuthTransaction(transaction());
  const consumed = await instance.consumeOAuthTransaction({
    stateHash: STATE_HASH, cookieHash: COOKIE_HASH, now: 1_001
  });
  assert.equal(consumed.nonce, "n".repeat(24));
  assert.equal(consumed.codeVerifier, "v".repeat(43));
  assert.equal(consumed.redirectUri, "https://preview.example.test/auth/google/callback");
  assert.equal(await instance.consumeOAuthTransaction({
    stateHash: STATE_HASH, cookieHash: COOKIE_HASH, now: 1_002
  }), null);
});

test("OAuth transaction rejects duplicate state, wrong cookie binding, and expired state", async () => {
  const { instance } = createHarness();
  await instance.createOAuthTransaction(transaction());
  await assert.rejects(
    () => instance.createOAuthTransaction(transaction({ cookieHash: "e".repeat(64) })),
    /OAUTH_TRANSACTION_ALREADY_EXISTS/
  );
  assert.equal(await instance.consumeOAuthTransaction({
    stateHash: STATE_HASH, cookieHash: "f".repeat(64), now: 1_001
  }), null);
  assert.equal(await instance.consumeOAuthTransaction({
    stateHash: STATE_HASH, cookieHash: COOKIE_HASH, now: 2_000
  }), null);
});

test("concurrent OAuth callback consumption has exactly one winner", async () => {
  const { instance } = createHarness();
  await instance.createOAuthTransaction(transaction());
  const input = { stateHash: STATE_HASH, cookieHash: COOKIE_HASH, now: 1_100 };
  const results = await Promise.all([
    instance.consumeOAuthTransaction(input),
    instance.consumeOAuthTransaction(input)
  ]);
  assert.equal(results.filter(Boolean).length, 1);
});

test("reviewer session resolves, refreshes idle expiry, and never extends absolute expiry", async () => {
  const { instance } = createHarness();
  await instance.createReviewerSession(session());
  assert.equal((await instance.resolveReviewerSession({
    sessionHash: SESSION_HASH, now: 1_500
  })).subject, "google-subject-123");
  const touched = await instance.touchReviewerSession({
    sessionHash: SESSION_HASH, now: 1_600, idleExpiresAt: 20_000
  });
  assert.equal(touched.idleExpiresAt, 10_000);
  assert.equal(touched.absoluteExpiresAt, 10_000);
  assert.equal(await instance.resolveReviewerSession({
    sessionHash: SESSION_HASH, now: 10_000
  }), null);
});

test("reviewer session rejects idle expiry, absolute expiry, and revocation", async () => {
  const { instance } = createHarness();
  await instance.createReviewerSession(session());
  assert.equal(await instance.resolveReviewerSession({
    sessionHash: SESSION_HASH, now: 2_000
  }), null);
  await instance.createReviewerSession(session({
    sessionHash: "d".repeat(64), idleExpiresAt: 9_000
  }));
  await instance.revokeReviewerSession({ sessionHash: "d".repeat(64), now: 1_500 });
  assert.equal(await instance.resolveReviewerSession({
    sessionHash: "d".repeat(64), now: 1_600
  }), null);
});

test("OAuth transaction and session operations fail closed on DO storage errors", async () => {
  const { instance } = createHarness({ failTransactions: true });
  await assert.rejects(
    () => instance.createOAuthTransaction(transaction()),
    /storage unavailable/
  );
  await assert.rejects(
    () => instance.createReviewerSession(session()),
    /storage unavailable/
  );
  await assert.rejects(
    () => instance.resolveReviewerSession({ sessionHash: SESSION_HASH, now: 1_500 }),
    /storage unavailable/
  );
});
