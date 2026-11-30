import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteApprovalLedger } from "../src/sqlite-approval-ledger.js";
import { createPreviewServer } from "../src/preview-server.js";
import { evaluateFuturesProposal, DEFAULT_FUTURES_POLICY } from "../src/futures-risk-engine.js";

const now = 1800000000000;
const proposal = {
  symbol: "BTC-USDT", side: "buy", orderType: "limit", quantity: 0.01,
  limitPrice: 100, stopLossPrice: 90, takeProfitPrice: 120,
  marketDataTimestamp: now
};
const historyProof = {mode:"demo",readOnly:true,status:"REFRESHED",complete:true,historyGap:false,streams:["BTC-USDT-SWAP","ETH-USDT-SWAP"].map(instId=>({instId,status:"REFRESHED",complete:true,historyGap:false,highWaterUTime:"1800000000000"}))};
const pnlProof = {mode:"demo",readOnly:true,status:"RECONCILED_COMPLETE",riskEngineEligible:true,positionsHistoryComplete:true,pnlImportComplete:true,instruments:["BTC-USDT-SWAP","ETH-USDT-SWAP"].map(instrumentId=>({instrumentId,matchedWithinTolerance:true,exchangeComponentConsistency:true}))};
const riskState = {
  mode: "demo", source: "OKX_DEMO_RECONCILIATION", readOnly: true,
  equityUsdt: 50, dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0,
  strategyDrawdownUsdt: 0, openPositions: [],
  positionsHistoryRefresh: historyProof, pnlReconciliation: pnlProof
};

async function fixture({ authenticated = true, state = riskState, evaluateRisk, policy, demoPerformance } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "okx-preview-server-"));
  const ledger = new SqliteApprovalLedger({ filename: join(directory, "preview.sqlite") });
  const app = createPreviewServer({
    ledger,
    clock: () => now,
    authenticateRequest: async req => {
      if (!authenticated || req.headers.authorization !== "Bearer preview-test-session") return null;
      return { subject: "preview-reviewer", roles: ["reviewer"] };
    },
    getRiskState: async () => typeof state === "function" ? state() : state,
    ...(demoPerformance ? { getDemoPerformance: demoPerformance } : {}),
    ...(evaluateRisk ? { evaluateRisk } : {}),
    ...(policy ? { policy } : {})
  });
  const { server } = app;
  assert.equal(Object.hasOwn(app, "gate"), false);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { authorization: "Bearer preview-test-session", "content-type": "application/json" };
  return {
    ledger, base, headers,
    async close() {
      await new Promise(resolve => server.close(resolve));
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test("preview HTTP flow risk-checks proposal and requires explicit reviewer approval", async () => {
  const f = await fixture();
  try {
    const created = await fetch(f.base + "/v1/tickets", {
      method: "POST", headers: f.headers, body: JSON.stringify({ proposal })
    });
    assert.equal(created.status, 201);
    const ticket = await created.json();
    assert.equal(typeof ticket.ticketId, "string");
    assert.equal(ticket.risk.modeledLossUsdt, 0.1);

    const approved = await fetch(f.base + `/v1/tickets/${ticket.ticketId}/approve`, {
      method: "POST",
      headers: { ...f.headers, "idempotency-key": "preview-approve-0001" },
      body: JSON.stringify({ proposal, confirmationPhrase: ticket.confirmationPhrase })
    });
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).approved, true);
    assert.equal(f.ledger.getAuditEvents(ticket.ticketId).filter(event => event.event_type === "approved").length, 1);
  } finally { await f.close(); }
});

test("unauthenticated requests cannot create approval tickets", async () => {
  const f = await fixture({ authenticated: false });
  try {
    const response = await fetch(f.base + "/v1/tickets", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ proposal, principal: { subject: "forged", roles: ["reviewer"] } })
    });
    assert.equal(response.status, 401);
    assert.equal(f.ledger.getAuditEvents("unknown").length, 0);
  } finally { await f.close(); }
});

test("risk is re-evaluated at approval and rejected if account state trips a stop", async () => {
  let currentState = riskState;
  const f = await fixture({ state: () => currentState });
  try {
    const created = await fetch(f.base + "/v1/tickets", {
      method: "POST", headers: f.headers, body: JSON.stringify({ proposal })
    });
    const ticket = await created.json();
    currentState = { ...riskState, dailyRealizedLossUsdt: 0.5 };
    const blocked = await fetch(f.base + `/v1/tickets/${ticket.ticketId}/approve`, {
      method: "POST",
      headers: { ...f.headers, "idempotency-key": "preview-approve-0002" },
      body: JSON.stringify({ proposal, confirmationPhrase: ticket.confirmationPhrase })
    });
    assert.equal(blocked.status, 422);
    assert.deepEqual((await blocked.json()).reasons, ["DAILY_LOSS_STOP"]);
  } finally { await f.close(); }
});

test("risk-invalid proposal is rejected before ticket creation", async () => {
  const f = await fixture({ state: { ...riskState, dailyRealizedLossUsdt: 0.5 } });
  try {
    const response = await fetch(f.base + "/v1/tickets", {
      method: "POST", headers: f.headers, body: JSON.stringify({ proposal })
    });
    assert.equal(response.status, 422);
    assert.deepEqual((await response.json()).reasons, ["DAILY_LOSS_STOP"]);
  } finally { await f.close(); }
});

test("approval endpoint rejects missing idempotency key", async () => {
  const f = await fixture();
  try {
    const created = await fetch(f.base + "/v1/tickets", {
      method: "POST", headers: f.headers, body: JSON.stringify({ proposal })
    });
    const ticket = await created.json();
    const response = await fetch(f.base + `/v1/tickets/${ticket.ticketId}/approve`, {
      method: "POST", headers: f.headers,
      body: JSON.stringify({ proposal, confirmationPhrase: ticket.confirmationPhrase })
    });
    assert.equal(response.status, 400);
  } finally { await f.close(); }
});

test("server refuses to start without durable ledger or auth verifier", () => {
  assert.throws(() => createPreviewServer({}), /DURABLE_LEDGER_REQUIRED/);
});

const futuresProposal = {
  instrumentId: "BTC-USDT-SWAP", side: "long", orderType: "limit", marginMode: "isolated",
  leverage: 2, contracts: 0.0001, contractValue: 1, entryPrice: 60000, markPrice: 60000,
  stopLossPrice: 59000, takeProfitPrice: 63000, liquidationPrice: 57000,
  marketDataTimestamp: now
};

test("preview approval gate can inject the isolated futures evaluator at ticket and approval time", async () => {
  const f = await fixture({
    evaluateRisk: evaluateFuturesProposal,
    policy: DEFAULT_FUTURES_POLICY
  });
  try {
    const created = await fetch(f.base + "/v1/tickets", {
      method: "POST", headers: f.headers, body: JSON.stringify({ proposal: futuresProposal })
    });
    assert.equal(created.status, 201);
    const ticket = await created.json();
    assert.equal(ticket.risk.marginRequiredUsdt, 3);
    assert.equal(ticket.risk.marginMode, "isolated");

    const approved = await fetch(f.base + `/v1/tickets/${ticket.ticketId}/approve`, {
      method: "POST",
      headers: { ...f.headers, "idempotency-key": "futures-preview-0001" },
      body: JSON.stringify({ proposal: futuresProposal, confirmationPhrase: ticket.confirmationPhrase })
    });
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).approved, true);
  } finally { await f.close(); }
});


// Read-only Demo dashboard fixture; this route never grants execution authority.
const demoDashboard = {
  reportType: "OKX_DEMO_PERFORMANCE_DASHBOARD",
  mode: "demo", readOnly: true, mutatesLedger: false,
  riskEngineEligible: false, orderExecution: false,
  status: "ATTENTION_REQUIRED", performance: { realizedPnlUsdt: 0 },
  attention: ["IMPORT_HISTORY_INCOMPLETE"]
};

test("authenticated GET exposes only a trusted read-only Demo performance report", async () => {
  let calls = 0;
  const f = await fixture({ demoPerformance: async () => { calls += 1; return demoDashboard; } });
  try {
    const response = await fetch(f.base + "/v1/demo/performance", {
      method: "GET", headers: { authorization: f.headers.authorization }
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.reportType, "OKX_DEMO_PERFORMANCE_DASHBOARD");
    assert.equal(body.mode, "demo");
    assert.equal(body.riskEngineEligible, false);
    assert.equal(body.orderExecution, false);
    assert.equal(calls, 1);
    assert.equal(f.ledger.getAuditEvents("unknown").length, 0);
  } finally { await f.close(); }
});

test("Demo performance endpoint requires reviewer auth and rejects untrusted providers", async () => {
  const denied = await fixture({ authenticated: false, demoPerformance: async () => demoDashboard });
  try {
    const response = await fetch(denied.base + "/v1/demo/performance", { method: "GET" });
    assert.equal(response.status, 401);
  } finally { await denied.close(); }

  const untrusted = await fixture({ demoPerformance: async () => ({ ...demoDashboard, orderExecution: true }) });
  try {
    const response = await fetch(untrusted.base + "/v1/demo/performance", {
      method: "GET", headers: { authorization: untrusted.headers.authorization }
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "DEMO_PERFORMANCE_UNTRUSTED" });
  } finally { await untrusted.close(); }
});

test("Demo performance endpoint is GET-only and unavailable unless explicitly configured", async () => {
  const f = await fixture();
  try {
    const post = await fetch(f.base + "/v1/demo/performance", {
      method: "POST", headers: f.headers, body: JSON.stringify({})
    });
    assert.equal(post.status, 405);
    const get = await fetch(f.base + "/v1/demo/performance", {
      method: "GET", headers: { authorization: f.headers.authorization }
    });
    assert.equal(get.status, 503);
    assert.deepEqual(await get.json(), { error: "DEMO_PERFORMANCE_UNAVAILABLE" });
  } finally { await f.close(); }
});
