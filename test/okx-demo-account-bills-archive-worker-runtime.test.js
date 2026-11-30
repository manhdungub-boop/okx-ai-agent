import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxDemoAccountBillsArchiveRuntime } from "../src/okx-demo-account-bills-archive-worker-runtime.js";

const NOW = Date.UTC(2026, 10, 30);
function environment() {
  const calls = [];
  const stub = {
    get: async input => { calls.push(["get", input]); return null; },
    save: async input => { calls.push(["save", input]); return true; },
    claimDailyRequest: async input => { calls.push(["claim", input]); return true; }
  };
  const env = { OKX_DEMO_MODE: "demo", OKX_DEMO_API_KEY: "k", OKX_DEMO_SECRET_KEY: "s",
    OKX_DEMO_PASSPHRASE: "p", OKX_DEMO_ACCOUNT_BILLS_ARCHIVE: {
      idFromName: name => { calls.push(["id", name]); return "durable-id"; },
      get: id => { calls.push(["stub", id]); return stub; }
    }};
  return { env, calls };
}

test("binds archive workflow only to the dedicated Durable Object name", async () => {
  const { env, calls } = environment();
  const runtime = createOkxDemoAccountBillsArchiveRuntime(env, {
    cryptoProvider: webcrypto, clock: () => NOW,
    fetchImpl: async () => {
      const bytes = new TextEncoder().encode(JSON.stringify({ code: "0", data: [{ result: "false", ts: String(NOW) }] }));
      return { status: 200, ok: true, headers: new Headers({ "content-type": "application/json" }),
        arrayBuffer: async () => bytes.buffer };
    }
  });
  const result = await runtime.run({ year: 2024, quarter: "Q3" });
  assert.equal(result.state, "GENERATING");
  assert.ok(calls.some(([kind, name]) => kind === "id" && name === "okx-demo-quarterly-account-bills-archive"));
  assert.ok(calls.some(([kind]) => kind === "claim"));
  assert.ok(calls.some(([kind]) => kind === "save"));
});

test("fails closed without Demo mode or dedicated namespace binding", () => {
  const { env } = environment();
  assert.throws(() => createOkxDemoAccountBillsArchiveRuntime({ ...env, OKX_DEMO_MODE: "live" }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoAccountBillsArchiveRuntime({ ...env, OKX_DEMO_ACCOUNT_BILLS_ARCHIVE: undefined }), /ARCHIVE_DURABLE_OBJECT_BINDING_REQUIRED/);
});
