import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxDemoAccountBillsArchiveWorkerClient } from "../src/okx-demo-account-bills-archive-worker-client.js";

const NOW = Date.UTC(2026, 10, 30);
const credentials = { mode: "demo", apiKey: "demo-key", secretKey: "demo-secret",
  passphrase: "demo-pass", cryptoProvider: webcrypto, clock: () => NOW };
function response(data) {
  const body = new TextEncoder().encode(JSON.stringify({ code: "0", data }));
  return { status: 200, ok: true, headers: new Headers({
    "content-type": "application/json", "content-length": String(body.byteLength)
  }), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
}

test("archive request uses signed Demo POST with exact body and simulation header", async () => {
  let captured;
  const client = createOkxDemoAccountBillsArchiveWorkerClient({ ...credentials,
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return response([{ result: "false", ts: String(NOW) }]);
    }});
  const result = await client.requestAccountBillsHistoryArchive({ year: 2024, quarter: "Q3", type: "2" });
  assert.equal(result.mode, "demo");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.redirect, "error");
  assert.equal(captured.init.headers["x-simulated-trading"], "1");
  assert.equal(captured.init.body, JSON.stringify({ year: "2024", quarter: "Q3", type: "2" }));
  assert.match(captured.init.headers["OK-ACCESS-SIGN"], /^[A-Za-z0-9+/]+=*$/);
  assert.match(captured.url, /openapi\\.okx\\.com\\/api\\/v5\\/account\\/bills-history-archive$/);
});

test("archive status uses signed GET and validates finished response", async () => {
  let captured;
  const client = createOkxDemoAccountBillsArchiveWorkerClient({ ...credentials,
    fetchImpl: async (url, init) => { captured = { url, init }; return response([{ state: "finished", fileHref: "https://archive.okx.com/a.csv" }]); } });
  const result = await client.getAccountBillsHistoryArchive({ year: 2024, quarter: "Q3" });
  assert.equal(result.data[0].state, "finished");
  assert.equal(captured.init.method, "GET");
  assert.match(captured.url, /year=2024.*quarter=Q3/);
});

test("rejects Live mode, unsupported path via surface absence, and current quarter", async () => {
  assert.throws(() => createOkxDemoAccountBillsArchiveWorkerClient({ ...credentials, mode: "live" }), /DEMO_MODE_REQUIRED/);
  const client = createOkxDemoAccountBillsArchiveWorkerClient({ ...credentials, fetchImpl: async () => response([{ result: "false", ts: String(NOW) }]) });
  await assert.rejects(() => client.requestAccountBillsHistoryArchive({ year: 2026, quarter: "Q4" }), /CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE/);
  assert.equal("placeOrder" in client, false);
});

test("rejects malformed OKX response and does not follow redirects", async () => {
  const bad = createOkxDemoAccountBillsArchiveWorkerClient({ ...credentials,
    fetchImpl: async (_url, init) => { assert.equal(init.redirect, "error"); return response([{ result: "maybe", ts: String(NOW) }]); } });
  await assert.rejects(() => bad.requestAccountBillsHistoryArchive({ year: 2024, quarter: "Q3" }), /OKX_DEMO_ARCHIVE_REQUEST_INVALID/);
});
