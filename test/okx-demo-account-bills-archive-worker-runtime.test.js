import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxDemoAccountBillsArchiveRuntime } from "../src/okx-demo-account-bills-archive-worker-runtime.js";

const NOW = Date.UTC(2026, 10, 30);
function environment() {
  const calls = [];
  let state = null;
  const stub = {
    get: async input => { calls.push(["get", input]); return state; },
    save: async input => { calls.push(["save", input]); state = input; return true; },
    claimDailyRequest: async input => { calls.push(["claim", input]); return true; },
    importValidatedArchive: async input => { calls.push(["import", input]); return { staged: true, duplicate: false, novelRowCount: input.records.length, importedToTradingLedger: false, complete: false, riskEngineEligible: false }; },
    getArchiveImport: async input => { calls.push(["getImport", input]); return null; }
  };
  const env = { OKX_DEMO_MODE: "demo", OKX_DEMO_API_KEY: "k", OKX_DEMO_SECRET_KEY: "s",
    OKX_DEMO_PASSPHRASE: "p", OKX_DEMO_ARCHIVE_DOWNLOAD_HOSTS: '["archive.okx.com"]', OKX_DEMO_ACCOUNT_BILLS_ARCHIVE: {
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
  const invalidAllowlist = environment();
  invalidAllowlist.env.OKX_DEMO_ARCHIVE_DOWNLOAD_HOSTS = "archive.okx.com";
  assert.throws(() => createOkxDemoAccountBillsArchiveRuntime(invalidAllowlist.env), /ARCHIVE_DOWNLOAD_HOST_ALLOWLIST_REQUIRED/);
  assert.deepEqual(invalidAllowlist.calls, []);
});

test("rejects missing Preview credentials before Durable Object access", () => {
  for (const name of ["OKX_DEMO_API_KEY", "OKX_DEMO_SECRET_KEY", "OKX_DEMO_PASSPHRASE"]) {
    const { env, calls } = environment();
    delete env[name];
    assert.throws(() => createOkxDemoAccountBillsArchiveRuntime(env), /OKX_DEMO_CREDENTIALS_REQUIRED/);
    assert.deepEqual(calls, []);
  }
});

test("checkAndStage downloads, WebCrypto-validates, and atomically stages READY archive outside trading ledger", async () => {
  const { env, calls } = environment();
  let now = NOW;
  const csv = new TextEncoder().encode("billId,ts,type,subType,balChg,ccy\n900,1720000000000,2,1,-0.1,USDT");
  let apiCalls = 0;
  const runtime = createOkxDemoAccountBillsArchiveRuntime(env, {
    cryptoProvider: webcrypto, clock: () => now,
    fetchImpl: async (url, init) => {
      apiCalls += 1;
      if (String(url).includes("openapi.okx.com")) {
        const data = apiCalls === 1 ? [{ result: "false", ts: String(NOW) }] :
          [{ state: "finished", fileHref: "https://archive.okx.com/file.csv" }];
        const bytes = new TextEncoder().encode(JSON.stringify({ code: "0", data }));
        return { status: 200, ok: true, headers: new Headers({ "content-type": "application/json" }),
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      }
      return { status: 200, redirected: false, url: String(url),
        headers: new Headers({ "content-type": "text/csv", "content-length": String(csv.byteLength) }),
        body: new ReadableStream({ start(controller) { controller.enqueue(csv); controller.close(); } }) };
    }
  });
  const requested = await runtime.run({ year: 2024, quarter: "Q3" });
  assert.equal(requested.state, "GENERATING");
  now = NOW + 2 * 60 * 60 * 1000;
  const staged = await runtime.checkAndStage({ year: 2024, quarter: "Q3" });
  assert.equal(staged.state, "STAGED");
  assert.equal(staged.rowCount, 1);
  assert.equal(staged.importedToTradingLedger, false);
  assert.equal(staged.complete, false);
  assert.equal(staged.riskEngineEligible, false);
  assert.ok(calls.some(([kind]) => kind === "import"));
  assert.equal("fileHref" in staged, false);
});
