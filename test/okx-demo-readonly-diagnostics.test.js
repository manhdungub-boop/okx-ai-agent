import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoReadOnlyDiagnosticsHandler } from "../src/okx-demo-readonly-diagnostics.js";

const now = 1_800_000_000_000;
const tagged = data => ({ source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data });
function makeClient(overrides = {}) {
  return {
    getBalance: async () => tagged([{ details: [{ ccy: "USDT", cashBal: "98765.43" }] }]),
    getPositions: async () => tagged([
      { instType: "SWAP", instId: "BTC-USDT-SWAP", pos: "0" },
      { instType: "SWAP", instId: "ETH-USDT-SWAP", pos: "0" }
    ]),
    getAccountPositionRisk: async () => tagged([{
      ts: String(now - 1200), posData: [], balData: [{ ccy: "USDT", cashBal: "98765.43" }]
    }]),
    getAccountConfig: async () => tagged([{ posMode: "net_mode", acctLv: "2" }]),
    ...overrides
  };
}
const reviewer = async () => ({ subject: "reviewer-subject", roles: ["reviewer"] });
const request = method => new Request("https://preview.example/internal/diagnostics/okx-demo", { method });

test("diagnostics is closed when its independent flag is disabled", async () => {
  let authCalls = 0;
  const handler = createOkxDemoReadOnlyDiagnosticsHandler({
    enabled: false,
    authenticateRequest: async () => { authCalls++; return reviewer(); },
    accountClient: makeClient()
  });
  const response = await handler(request("GET"));
  assert.equal(response.status, 404);
  assert.equal(authCalls, 0);
});

test("diagnostics requires an authenticated reviewer before any exchange read", async () => {
  let readCalls = 0;
  const client = makeClient({
    getBalance: async () => { readCalls++; return tagged([{}]); }
  });
  const handler = createOkxDemoReadOnlyDiagnosticsHandler({
    enabled: true, authenticateRequest: async () => null, accountClient: client, clock: () => now
  });
  const response = await handler(request("GET"));
  assert.equal(response.status, 401);
  assert.equal(readCalls, 0);
});

test("diagnostics accepts GET only", async () => {
  let authCalls = 0;
  const handler = createOkxDemoReadOnlyDiagnosticsHandler({
    enabled: true,
    authenticateRequest: async () => { authCalls++; return reviewer(); },
    accountClient: makeClient(),
    clock: () => now
  });
  const response = await handler(request("POST"));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
  assert.equal(authCalls, 0);
});

test("diagnostics returns sanitized read health and never exposes account amounts", async () => {
  const handler = createOkxDemoReadOnlyDiagnosticsHandler({
    enabled: true, authenticateRequest: reviewer, accountClient: makeClient(), clock: () => now
  });
  const response = await handler(request("GET"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, "OK");
  assert.equal(body.mode, "demo");
  assert.equal(body.readOnly, true);
  assert.equal(body.orderExecution, false);
  assert.deepEqual(body.checks, {
    balanceRead: "ok",
    positionsRead: "ok",
    accountPositionRiskRead: "ok",
    accountConfigRead: "ok"
  });
  assert.deepEqual(body.positions.instruments, ["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
  assert.equal(body.account.positionMode, "net_mode");
  assert.equal(JSON.stringify(body).includes("98765.43"), false);
});

test("diagnostics fails closed on stale or malformed account snapshots", async () => {
  const client = makeClient({
    getAccountPositionRisk: async () => tagged([{
      ts: String(now - 60_000), posData: [], balData: []
    }])
  });
  const handler = createOkxDemoReadOnlyDiagnosticsHandler({
    enabled: true, authenticateRequest: reviewer, accountClient: client, clock: () => now
  });
  const response = await handler(request("GET"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "DEMO_ACCOUNT_READ_FAILED" });
});

test("diagnostics rejects non-allowlisted instruments", async () => {
  const client = makeClient({
    getPositions: async () => tagged([{ instType: "SWAP", instId: "DOGE-USDT-SWAP" }])
  });
  const handler = createOkxDemoReadOnlyDiagnosticsHandler({
    enabled: true, authenticateRequest: reviewer, accountClient: client, clock: () => now
  });
  const response = await handler(request("GET"));
  assert.equal(response.status, 503);
});
