import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { runOkxDemoReadOnlySmoke } from "../scripts/okx-demo-readonly-smoke.mjs";

const FIXED_MS = 1796630000000;
const FIXED_TIME = new Date(FIXED_MS).toISOString();
const CREDS = { apiKey: "demo-key", secretKey: "demo-secret", passphrase: "demo-passphrase" };

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json; charset=utf-8" }
  });
}

test("rejects missing Demo credentials before network access", async () => {
  let calls = 0;
  await assert.rejects(() => runOkxDemoReadOnlySmoke({
    fetchImpl: async () => { calls += 1; return jsonResponse({}); }
  }), /OKX_DEMO_CREDENTIALS_REQUIRED/);
  assert.equal(calls, 0);
});

test("performs only server-time and signed Demo account-config GET requests", async () => {
  const calls = [];
  const result = await runOkxDemoReadOnlySmoke({
    ...CREDS,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/api/v5/public/time")) {
        return jsonResponse({ code: "0", data: [{ ts: String(FIXED_MS) }] });
      }
      if (url.endsWith("/api/v5/account/config")) {
        return jsonResponse({ code: "0", data: [{ acctLv: "2", posMode: "net_mode" }] });
      }
      throw new Error("UNEXPECTED_ENDPOINT");
    }
  });

  assert.deepEqual(result, { ok: true, mode: "demo", readOnly: true, endpoint: "account-config" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[1].options.method, "GET");
  assert.equal(calls[1].options.redirect, "error");
  assert.equal(calls[1].options.headers["x-simulated-trading"], "1");
  assert.equal(calls[1].options.headers["OK-ACCESS-KEY"], CREDS.apiKey);
  assert.equal(calls[1].options.headers["OK-ACCESS-PASSPHRASE"], CREDS.passphrase);
  assert.equal(calls[1].options.headers["OK-ACCESS-TIMESTAMP"], FIXED_TIME);
  assert.equal(calls[1].options.headers["OK-ACCESS-SIGN"],
    createHmac("sha256", CREDS.secretKey).update(FIXED_TIME + "GET" + "/api/v5/account/config").digest("base64"));
  assert.equal(new URL(calls[1].url).pathname, "/api/v5/account/config");
});

test("fails closed and returns only a sanitized numeric OKX error code", async () => {
  await assert.rejects(() => runOkxDemoReadOnlySmoke({
    ...CREDS,
    fetchImpl: async url => url.endsWith("/api/v5/public/time")
      ? jsonResponse({ code: "0", data: [{ ts: String(FIXED_MS) }] })
      : jsonResponse({ code: "50102", msg: "private provider diagnostic", data: [] })
  }), error => error.message === "OKX_DEMO_ACCOUNT_CONFIG_REJECTED_50102");
});

test("does not call any write endpoint", async () => {
  const paths = [];
  await runOkxDemoReadOnlySmoke({
    ...CREDS,
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      return path.endsWith("/time")
        ? jsonResponse({ code: "0", data: [{ ts: String(FIXED_MS) }] })
        : jsonResponse({ code: "0", data: [{ acctLv: "2" }] });
    }
  });
  assert.deepEqual(paths, ["/api/v5/public/time", "/api/v5/account/config"]);
  assert.ok(paths.every(path => !/order|cancel|amend|transfer|withdraw/i.test(path)));
});
