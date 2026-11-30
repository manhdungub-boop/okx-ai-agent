import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOkxDemoPerformanceDashboard,
  calculateOkxDemoEquityDrawdown
} from "../src/okx-demo-performance-dashboard.js";

const integrity = {
  mode: "demo", readOnly: true, mutatesLedger: false,
  status: "PASS", complete: true
};
const pnl = { mode: "demo", readOnly: true, status: "MATCHED_NOT_PROOF_OF_COMPLETENESS" };
const cash = { mode: "demo", readOnly: true, status: "MATCHED_NOT_PROOF_OF_COMPLETENESS" };
const bills = { mode: "demo", readOnly: true, status: "CLASSIFIED_WITH_NO_PNL_IMPORT" };
const accountBillPnl = { mode: "demo", readOnly: true, status: "MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS", matchedCount: 2, unresolvedCount: 0 };
const events = [
  {
    eventId: "fill-1", eventType: "realized_pnl", occurredAt: 1799999991000,
    pnlUsdt: 1.9, source: "okx_demo_fills",
    details: { instrumentId: "BTC-USDT-SWAP", feeUsdt: -0.1, fillPnlUsdt: 2 }
  },
  {
    eventId: "funding-1", eventType: "realized_pnl", occurredAt: 1799999992000,
    pnlUsdt: -0.02, source: "okx_demo_funding",
    details: { instrumentId: "BTC-USDT-SWAP", balanceChangeUsdt: -0.02 }
  },
  {
    eventId: "equity-1", eventType: "equity_snapshot", occurredAt: 1799999990000,
    equityUsdt: 100, source: "okx_demo_account_position_risk",
    details: { currency: "USDT", accountingField: "balData.USDT.eq" }
  },
  {
    eventId: "equity-2", eventType: "equity_snapshot", occurredAt: 1799999993000,
    equityUsdt: 95, source: "okx_demo_account_position_risk",
    details: { currency: "USDT", accountingField: "balData.USDT.eq" }
  }
];
const ledger = { getEvents: () => events };
const base = overrides => buildOkxDemoPerformanceDashboard({
  mode: "demo", ledger, importIntegrity: integrity,
  pnlReconciliation: pnl, cashReconciliation: cash,
  billClassification: bills, accountBillPnlReconciliation: accountBillPnl, nowMs: 1800000000000,
  maxEquitySnapshotAgeMs: 30000, ...overrides
});

test("builds a read-only Demo dashboard with net PnL, costs and equity drawdown", () => {
  const report = base();
  assert.equal(report.status, "RECONCILED_NOT_PROOF_OF_PROFITABILITY");
  assert.equal(report.readOnly, true);
  assert.equal(report.mutatesLedger, false);
  assert.equal(report.riskEngineEligible, false);
  assert.equal(report.orderExecution, false);
  assert.ok(Math.abs(report.performance.realizedPnlUsdt - 1.88) < 1e-9);
  assert.equal(report.performance.fillFeeFieldSumUsdt, -0.1);
  assert.equal(report.performance.fundingBalanceChangeUsdt, -0.02);
  assert.equal(report.equity.latestEquityUsdt, 95);
  assert.equal(report.equity.maxDrawdownUsdt, 5);
  assert.equal(report.equity.maxDrawdownPct, 5);
  assert.equal(report.performance.winRate, null);
  assert.equal(report.performance.profitFactor, null);
  assert.deepEqual(report.attention, []);
});

test("does not hide incomplete history, stale equity or unreconciled sources", () => {
  const report = base({
    importIntegrity: { ...integrity, complete: false },
    pnlReconciliation: { ...pnl, status: "RECONCILIATION_GAP" },
    cashReconciliation: { ...cash, status: "HISTORY_INCOMPLETE" },
    billClassification: { ...bills, status: "REVIEW_REQUIRED" },
    nowMs: 1800000100000
  });
  assert.equal(report.status, "ATTENTION_REQUIRED");
  assert.ok(report.attention.includes("IMPORT_HISTORY_INCOMPLETE"));
  assert.ok(report.attention.includes("EQUITY_SNAPSHOT_STALE"));
  assert.ok(report.attention.includes("PNL_RECONCILIATION_NOT_CONFIRMED"));
  assert.ok(report.attention.includes("CASH_RECONCILIATION_NOT_CONFIRMED"));
  assert.ok(report.attention.includes("ACCOUNT_BILLS_REVIEW_REQUIRED"));
});

test("keeps Paper report metadata separate from Demo account metrics", () => {
  const report = base({
    paperReport: {
      reportType: "PAPER_PORTFOLIO_SNAPSHOT",
      dataSource: "SQLITE_PAPER_PORTFOLIO_LEDGER",
      asOfMs: 1799999999000,
      realizedPnlUsdt: 999
    }
  });
  assert.equal(report.paperTrading.status, "SEPARATE_PAPER_LEDGER_NOT_MERGED_WITH_DEMO");
  assert.equal(report.performance.realizedPnlUsdt, 1.88);
  assert.equal(report.dataSources.paperTrading, "SQLITE_PAPER_PORTFOLIO_LEDGER");
});

test("requires trusted Demo import integrity and rejects invalid ledger events", () => {
  assert.throws(() => base({ mode: "live" }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => base({ importIntegrity: null }), /DEMO_IMPORT_INTEGRITY_REQUIRED/);
  assert.throws(() => buildOkxDemoPerformanceDashboard({
    mode: "demo", ledger: { getEvents: () => [{
      eventType: "realized_pnl", occurredAt: 1, pnlUsdt: 5,
      source: "untrusted", details: { instrumentId: "BTC-USDT-SWAP" }
    }] }, importIntegrity: integrity, nowMs: 2
  }), /DEMO_DASHBOARD_PNL_EVENT_INVALID/);
});

test("requires at least two valid equity snapshots for drawdown", () => {
  assert.deepEqual(calculateOkxDemoEquityDrawdown([]), {
    maxDrawdownUsdt: null, maxDrawdownPct: null, peakEquityUsdt: null,
    snapshotCount: 0, unavailableReason: "AT_LEAST_TWO_EQUITY_SNAPSHOTS_REQUIRED"
  });
  assert.throws(() => calculateOkxDemoEquityDrawdown([
    { occurredAt: 2, equityUsdt: 100 }, { occurredAt: 1, equityUsdt: 90 }
  ]), /DEMO_EQUITY_SNAPSHOT_INVALID/);
});
