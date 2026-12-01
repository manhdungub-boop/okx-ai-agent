import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleReviewerSessionAuthenticator } from "../src/google-reviewer-session-authenticator.js";

const SESSION_SECRET = "s".repeat(43);
async function hashHex(purpose, value) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(purpose + ":v1:" + value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
const SESSION_HASH = await hashHex("okx-google-reviewer-session", SESSION_SECRET);
const NOW = 1_800_000_000_000;

function cookie(value = SESSION_SECRET) {
  return "__Host-okx_reviewer_session=" + value;
}

function fixture({ session = {
  subject: "google-subject-123",
  createdAt: NOW - 1_000,
  absoluteExpiresAt: NOW + 60_000,
  idleExpiresAt: NOW + 30_000
}, fail = false } = {}) {
  const calls = [];
  const ledger = {
    async resolveReviewerSession(input) {
      calls.push(["resolve", input]);
      if (fail) throw new Error("storage secret detail");
      return session;
    },
    async touchReviewerSession(input) {
      calls.push(["touch", input]);
      if (fail) throw new Error("storage secret detail");
      return session ? { ...session, idleExpiresAt: Math.min(NOW + 30 * 60 * 1000, session.absoluteExpiresAt) } : null;
    }
  };
  const authenticate = createGoogleReviewerSessionAuthenticator({
    executionLedger: ledger,
    cryptoProvider: globalThis.crypto,
    clock: () => NOW
  });
  return { authenticate, calls };
}

test("valid opaque session cookie resolves the reviewer and refreshes idle expiry", async () => {
  const { authenticate, calls } = fixture();
  const request = new Request("https://preview.example.test/api/demo/execution/health", {
    headers: { cookie: cookie() }
  });
  const principal = await authenticate(request);
  assert.equal(principal.subject, "google-subject-123");
  assert.deepEqual(principal.roles, ["reviewer"]);
  assert.equal(principal.sessionSecret, SESSION_SECRET);
  assert.equal(principal.csrfToken.length, 64);
  assert.deepEqual(calls.map(call => call[0]), ["resolve", "touch"]);
  assert.equal(calls[0][1].sessionHash, SESSION_HASH);
  assert.equal(calls[1][1].sessionHash, SESSION_HASH);
});

test("missing, malformed or duplicate session cookies fail closed without bearer fallback", async () => {
  const { authenticate, calls } = fixture();
  assert.equal(await authenticate(new Request("https://preview.example.test/", {
    headers: { authorization: "Bearer forged-id-token" }
  })), null);
  assert.equal(await authenticate(new Request("https://preview.example.test/", {
    headers: { cookie: "__Host-okx_reviewer_session=bad" }
  })), null);
  assert.equal(await authenticate(new Request("https://preview.example.test/", {
    headers: { cookie: cookie() + "; " + cookie() }
  })), null);
  assert.equal(calls.length, 0);
});

test("expired, revoked or unavailable sessions fail closed", async () => {
  for (const session of [
    null,
    { subject: "google-subject-123", createdAt: NOW - 10, absoluteExpiresAt: NOW, idleExpiresAt: NOW + 1 },
    { subject: "google-subject-123", createdAt: NOW - 10, absoluteExpiresAt: NOW + 100, idleExpiresAt: NOW }
  ]) {
    const { authenticate } = fixture({ session });
    assert.equal(await authenticate(new Request("https://preview.example.test/", {
      headers: { cookie: cookie() }
    })), null);
  }
  const failed = fixture({ fail: true });
  assert.equal(await failed.authenticate(new Request("https://preview.example.test/", {
    headers: { cookie: cookie() }
  })), null);
});

test("session cookie parsing is bounded and does not accept attacker-controlled identity fields", async () => {
  const { authenticate, calls } = fixture();
  const request = new Request("https://preview.example.test/", {
    headers: { cookie: cookie() + "; reviewer=attacker; role=admin" }
  });
  const principal = await authenticate(request);
  assert.equal(principal.subject, "google-subject-123");
  assert.deepEqual(principal.roles, ["reviewer"]);
  assert.equal(principal.reviewer, undefined);
  assert.equal(calls.length, 2);
});
