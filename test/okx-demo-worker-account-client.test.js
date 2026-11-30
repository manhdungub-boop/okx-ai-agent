import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoWorkerAccountClient } from "../src/okx-demo-worker-account-client.js";

function response(data, { code = "0", contentType = "application/json" } = {}) {
  return new Response(JSON.stringify({ code, data }), {
    status: 200, headers: { "content-type": contentType }
  });
}
function createClient(fetchImpl) {
  const calls = [];
  const signer = {
    mode: "demo", readOnly: true,
    async signGet(path) {
      calls.push(path);
      return Object.freeze({ "x-simulated-trading": "1", "OK-ACCESS-SIGN": "test-signature" });
    }
  };
  return {
    calls,
    client: createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer, fetchImpl, timeoutMs: 1000
    })
  };
}

test("Workers account client reads only Demo balance and account-position-risk endpoints", async () => {
  const { calls, client } = createClient(async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["x-simulated-trading"], "1");
    if (url.endsWith("/api/v5/account/balance")) {
      return response([{ details: [{ ccy: "USDT", cashBal: "50", uTime: "1800000000000" }] }]);
    }
    return response([{ ts: "1800000000000", balData: [{ ccy: "USDT", eq: "50" }], posData: [] }]);
  });

  const balance = await client.getBalance();
  const risk = await client.getAccountPositionRisk();
  assert.equal(balance.source, "OKX_DEMO_PRIVATE_REST");
  assert.equal(balance.mode, "demo");
  assert.equal(balance.readOnly, true);
  assert.equal(balance.data[0].details[0].cashBal, "50");
  assert.equal(risk.data[0].balData[0].eq, "50");
  assert.deepEqual(calls, [
    "/api/v5/account/balance",
    "/api/v5/account/account-position-risk?instType=SWAP"
  ]);
  assert.equal(typeof client.placeOrder, "undefined");
  assert.equal(typeof client.cancelOrder, "undefined");
});

test("Workers account client rejects Live mode, invalid responses and non-JSON payloads", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  assert.throws(() => createOkxDemoWorkerAccountClient({
    mode: "live", readOnly: true, signer, fetchImpl: async () => response([])
  }), /DEMO_MODE_REQUIRED/);
  const bad = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer, fetchImpl: async () => response([], { code: "500" })
  });
  await assert.rejects(() => bad.getBalance(), /OKX_DEMO_API_ERROR/);
  const html = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => response([], { contentType: "text/html" })
  });
  await assert.rejects(() => html.getBalance(), /OKX_DEMO_CONTENT_TYPE_INVALID/);
  const malformed = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => new Response("{", { status: 200, headers: { "content-type": "application/json" } })
  });
  await assert.rejects(() => malformed.getBalance(), /OKX_DEMO_JSON_INVALID/);
});


test("Workers account client rejects oversized responses before parsing", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  const oversized = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json", "content-length": String(300 * 1024) }
    })
  });
  await assert.rejects(() => oversized.getBalance(), /OKX_DEMO_RESPONSE_TOO_LARGE/);
});

test("Workers account client aborts a stalled Demo request at its timeout", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  let observedSignal;
  const stalled = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer, timeoutMs: 100,
    fetchImpl: async (_url, init) => {
      observedSignal = init.signal;
      return new Promise(() => {});
    }
  });
  await assert.rejects(() => stalled.getBalance(), /OKX_DEMO_REQUEST_TIMEOUT/);
  assert.equal(observedSignal?.aborted, true);
});


test("Workers account client timeout remains active while consuming the response body", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  let observedSignal;
  const stalledBody = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer, timeoutMs: 100,
    fetchImpl: async (_url, init) => {
      observedSignal = init.signal;
      return {
        status: 200,
        ok: true,
        headers: { get(name) {
          if (name === "content-type") return "application/json";
          if (name === "content-length") return null;
          return null;
        } },
        arrayBuffer: () => new Promise(() => {})
      };
    }
  });
  await assert.rejects(() => stalledBody.getBalance(), /OKX_DEMO_REQUEST_TIMEOUT/);
  assert.equal(observedSignal?.aborted, true);
});


test("Workers account client enforces the byte limit when Content-Length is absent", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  const oversizedBytes = new TextEncoder().encode(" ".repeat(256 * 1024 + 1));
  const client = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: { get(name) {
        if (name === "content-type") return "application/json";
        return null;
      } },
      arrayBuffer: async () => oversizedBytes.buffer
    })
  });
  await assert.rejects(() => client.getBalance(), /OKX_DEMO_RESPONSE_TOO_LARGE/);
});

test("Workers account client rejects throttled and server-error HTTP responses", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  for (const status of [429, 500, 502, 503]) {
    const client = createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer,
      fetchImpl: async () => new Response("{}", {
        status, headers: { "content-type": "application/json" }
      })
    });
    await assert.rejects(() => client.getBalance(), /OKX_DEMO_HTTP_ERROR/);
  }
});

test("Workers account client rejects structurally invalid Demo balance and risk payloads", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  const invalidBalance = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => response([{ details: {} }])
  });
  await assert.rejects(() => invalidBalance.getBalance(), /OKX_DEMO_BALANCE_INVALID/);

  const invalidRisk = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => response([{ ts: "not-a-timestamp", balData: [], posData: [] }])
  });
  await assert.rejects(() => invalidRisk.getAccountPositionRisk(), /OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID/);
});
