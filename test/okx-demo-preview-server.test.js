import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoPreviewServer } from "../src/okx-demo-preview-server.js";

const at = 1800000000000;
function strategyLedger() {
  const pnl = [
    "okx_demo_fills:BTC-USDT-SWAP", "okx_demo_fills:ETH-USDT-SWAP",
    "okx_demo_funding:BTC-USDT-SWAP", "okx_demo_funding:ETH-USDT-SWAP"
  ];
  const positions = [
    "okx_demo_positions_history:BTC-USDT-SWAP",
    "okx_demo_positions_history:ETH-USDT-SWAP"
  ];
  const bills = "okx_demo_account_bills:USDT";
  const cp = streamKey => ({
    streamKey, cursorBillId: null, cursorUTime: null,
    complete: true, updatedAt: at, pagesCommitted: 1, rowsCommitted: 0
  });
  const audit = streamKey => [{
    streamKey, cursorBillId: null, cursorUTime: null, complete: true,
    committedAt: at, pageRows: 0, pagesCommitted: 1, rowsCommitted: 0
  }];
  return {
    getEvents: () => [],
    getImportCheckpoint: key => pnl.includes(key) ? cp(key) : null,
    getImportCheckpointAudit: key => pnl.includes(key) ? audit(key) : [],
    getPositionsHistoryCheckpoint: key => positions.includes(key) ? cp(key) : null,
    getPositionsHistoryCheckpointAudit: key => positions.includes(key) ? audit(key) : [],
    getPositionsHistory: () => [],
    getAccountBillsCheckpoint: key => key === bills ? cp(key) : null,
    getAccountBillsCheckpointAudit: key => key === bills ? audit(key) : [],
    getAccountBills: () => []
  };
}

test("wires persisted Demo provider into authenticated Preview GET endpoint", async () => {
  const approvalLedger = {
    createTicket() { throw new Error("NOT_USED"); },
    consumeTicket() { throw new Error("NOT_USED"); }
  };
  const preview = createOkxDemoPreviewServer({
    approvalLedger, strategyLedger: strategyLedger(),
    authenticateRequest: async req => req.headers.authorization === "Bearer reviewer"
      ? { subject: "preview-reviewer", roles: ["reviewer"] } : null,
    getRiskState: async () => ({}), clock: () => at + 1000
  });
  await new Promise((resolve, reject) => {
    preview.server.once("error", reject);
    preview.server.listen(0, "127.0.0.1", resolve);
  });
  const address = preview.server.address();
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const denied = await fetch(base + "/v1/demo/performance");
    assert.equal(denied.status, 401);
    const response = await fetch(base + "/v1/demo/performance", {
      headers: { authorization: "Bearer reviewer" }
    });
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.reportType, "OKX_DEMO_PERFORMANCE_DASHBOARD");
    assert.equal(report.mode, "demo");
    assert.equal(report.readOnly, true);
    assert.equal(report.mutatesLedger, false);
    assert.equal(report.riskEngineEligible, false);
    assert.equal(report.orderExecution, false);
    assert.equal(report.reconciliation.importIntegrity, "PASS");
    assert.equal(report.status, "ATTENTION_REQUIRED");
    const post = await fetch(base + "/v1/demo/performance", {
      method: "POST", headers: { authorization: "Bearer reviewer" }
    });
    assert.equal(post.status, 405);
  } finally {
    await new Promise(resolve => preview.server.close(resolve));
  }
});

test("rejects live mode and missing separate approval or strategy ledger", () => {
  assert.throws(() => createOkxDemoPreviewServer({
    approvalLedger: { createTicket() {}, consumeTicket() {} },
    strategyLedger: strategyLedger(), authenticateRequest: async () => null,
    getRiskState: async () => ({}), mode: "live"
  }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoPreviewServer({
    strategyLedger: strategyLedger(), authenticateRequest: async () => null,
    getRiskState: async () => ({})
  }), /DURABLE_LEDGER_REQUIRED/);
});


test("defaults Demo Preview ticket checks to the isolated futures risk engine", async () => {
  const approvalLedger = {
    createTicket() {},
    consumeTicket() {}
  };
  const preview = createOkxDemoPreviewServer({
    approvalLedger,
    strategyLedger: strategyLedger(),
    authenticateRequest: async req => req.headers.authorization === "Bearer reviewer"
      ? { subject: "preview-reviewer", roles: ["reviewer"] } : null,
    getRiskState: async () => ({
      mode: "demo", source: "OKX_DEMO_RECONCILIATION", readOnly: true,
      equityUsdt: 50, openPositions: [],
      dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0, strategyDrawdownUsdt: 0,
      positionsHistoryRefresh: {"mode":"demo","readOnly":true,"status":"REFRESHED","complete":true,"historyGap":false,"streams":[{"instId":"BTC-USDT-SWAP","status":"REFRESHED","complete":true,"historyGap":false,"highWaterUTime":"1800000000000"},{"instId":"ETH-USDT-SWAP","status":"REFRESHED","complete":true,"historyGap":false,"highWaterUTime":"1800000000000"}]},
      pnlReconciliation: {"mode":"demo","readOnly":true,"status":"RECONCILED_COMPLETE","riskEngineEligible":true,"positionsHistoryComplete":true,"pnlImportComplete":true,"instruments":[{"instrumentId":"BTC-USDT-SWAP","matchedWithinTolerance":true,"exchangeComponentConsistency":true},{"instrumentId":"ETH-USDT-SWAP","matchedWithinTolerance":true,"exchangeComponentConsistency":true}]}
    }),
    clock: () => at
  });
  await new Promise((resolve, reject) => {
    preview.server.once("error", reject);
    preview.server.listen(0, "127.0.0.1", resolve);
  });
  const address = preview.server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const proposal = {
    instrumentId: "BTC-USDT-SWAP", side: "long", orderType: "limit", marginMode: "isolated",
    leverage: 2, contracts: 0.0001, contractValue: 1, entryPrice: 60000, markPrice: 60000,
    stopLossPrice: 59000, takeProfitPrice: 63000, liquidationPrice: 57000,
    marketDataTimestamp: at
  };
  try {
    const response = await fetch(base + "/v1/tickets", {
      method: "POST",
      headers: { authorization: "Bearer reviewer", "content-type": "application/json" },
      body: JSON.stringify({ proposal })
    });
    assert.equal(response.status, 201);
    const ticket = await response.json();
    assert.equal(ticket.risk.marginMode, "isolated");
    assert.equal(ticket.risk.marginRequiredUsdt, 3);
  } finally {
    await new Promise(resolve => preview.server.close(resolve));
  }
});
