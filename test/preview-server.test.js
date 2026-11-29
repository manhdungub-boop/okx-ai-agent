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
const riskState = {
  mode: "demo", source: "OKX_DEMO_RECONCILIATION", readOnly: true,
  equityUsdt: 50, dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0,
  strategyDrawdownUsdt: 0, openPositions: []
};

async function fixture({ authenticated = true, state = riskState, evaluateRisk, policy } = {}) {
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
