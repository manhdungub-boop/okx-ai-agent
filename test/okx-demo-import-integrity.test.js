import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { auditOkxDemoImportIntegrity } from "../src/okx-demo-import-integrity.js";
import { classifyPersistedOkxDemoAccountBills } from "../src/okx-demo-account-bill-classifier.js";
import { reconcileOkxDemoCashBalanceFromLedger } from "../src/okx-demo-cash-balance-reconciliation.js";

const instruments = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];
const pnlStreams = instruments.flatMap(instId => [
  ["fills", `okx_demo_fills:${instId}`],
  ["funding", `okx_demo_funding:${instId}`]
]);
const positionStreams = instruments.map(instId =>
  `okx_demo_positions_history:${instId}`
);
const row = (posId, instId) => ({
  instType: "SWAP", instId, mgnMode: "isolated", posId,
  uTime: "1799999999000", type: "3", realizedPnl: "0",
  pnl: "0", fee: "0", fundingFee: "0", liqPenalty: "0"
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "okx-import-integrity-"));
  const filename = join(directory, "strategy.sqlite");
  return { directory, open: () => new SqliteStrategyLedger({ filename }) };
}

function seedCompleteEmptyStreams(ledger, includeAccountBills = true) {
  for (const [, streamKey] of pnlStreams) {
    ledger.commitRealizedPnlImportPage({
      streamKey, events: [], cursorBillId: null,
      complete: true, committedAt: 1800000000000
    });
  }
  for (const streamKey of positionStreams) {
    ledger.commitPositionsHistoryImportPage({
      streamKey, records: [], cursorUTime: null,
      complete: true, committedAt: 1800000000000
    });
  }
  if (includeAccountBills) {
    ledger.commitAccountBillsImportPage({
      streamKey: "okx_demo_account_bills:USDT", records: [],
      cursorBillId: null, complete: true, committedAt: 1800000000000
    });
  }
}

test("passes for realistic partially imported streams and preserves state", () => {
  const temp = setup();
  const ledger = temp.open();
  try {
    for (const [kind, streamKey] of pnlStreams) {
      const [, instId] = streamKey.match(/:(BTC|ETH)-USDT-SWAP$/);
      const instrumentId = instId + "-USDT-SWAP";
      const events = kind === "fills" && instId === "BTC" ? [{
        eventId: "fill-1", occurredAt: 1799999999000, pnlUsdt: -0.1,
        source: "okx_demo_fills", sourceRef: "BTC-USDT-SWAP:900",
        details: { instrumentId, billId: "900" }
      }] : [];
      ledger.commitRealizedPnlImportPage({
        streamKey, events, cursorBillId: events.length ? "900" : null,
        complete: true, committedAt: 1800000000000
      });
    }
    for (const streamKey of positionStreams) {
      const instId = streamKey.endsWith("BTC-USDT-SWAP") ? "BTC-USDT-SWAP" : "ETH-USDT-SWAP";
      const records = instId === "BTC-USDT-SWAP" ? [row("position-1", instId)] : [];
      if (records.length) {
        ledger.commitPositionsHistoryImportPage({
          streamKey, records, cursorUTime: "1799999999000",
          complete: false, committedAt: 1800000000000
        });
        ledger.commitPositionsHistoryImportPage({
          streamKey, records: [], cursorUTime: "1799999999000",
          complete: true, committedAt: 1800000001000
        });
      } else {
        ledger.commitPositionsHistoryImportPage({
          streamKey, records: [], cursorUTime: null,
          complete: true, committedAt: 1800000000000
        });
      }
    }

    ledger.commitAccountBillsImportPage({
      streamKey: "okx_demo_account_bills:USDT", records: [],
      cursorBillId: null, complete: true, committedAt: 1800000000000
    });
    const beforeEvents = ledger.getEvents({ eventType: "realized_pnl" });
    const beforePnl = pnlStreams.map(([, key]) => ledger.getImportCheckpoint(key));
    const beforePositions = positionStreams.map(key => ledger.getPositionsHistoryCheckpoint(key));
    const report = auditOkxDemoImportIntegrity({ mode: "demo", ledger });
    assert.equal(report.status, "PASS");
    assert.equal(report.complete, true);
    assert.equal(report.totalImportedPnlEvents, 1);
    assert.equal(report.totalPositionRecords, 1);
    assert.deepEqual(ledger.getEvents({ eventType: "realized_pnl" }), beforeEvents);
    assert.deepEqual(pnlStreams.map(([, key]) => ledger.getImportCheckpoint(key)), beforePnl);
    assert.deepEqual(positionStreams.map(key => ledger.getPositionsHistoryCheckpoint(key)), beforePositions);
  } finally {
    ledger.close();
    rmSync(temp.directory, { recursive: true, force: true });
  }
});

test("fails closed when checkpoint audit disagrees with imported PnL events", () => {
  const temp = setup();
  const ledger = temp.open();
  try {
    seedCompleteEmptyStreams(ledger);
    const tamperedView = {
      getImportCheckpoint: ledger.getImportCheckpoint.bind(ledger),
      getImportCheckpointAudit: ledger.getImportCheckpointAudit.bind(ledger),
      getPositionsHistoryCheckpoint: ledger.getPositionsHistoryCheckpoint.bind(ledger),
      getPositionsHistoryCheckpointAudit: ledger.getPositionsHistoryCheckpointAudit.bind(ledger),
      getPositionsHistory: ledger.getPositionsHistory.bind(ledger),
      getAccountBillsCheckpoint: ledger.getAccountBillsCheckpoint.bind(ledger),
      getAccountBillsCheckpointAudit: ledger.getAccountBillsCheckpointAudit.bind(ledger),
      getAccountBills: ledger.getAccountBills.bind(ledger),
      getEvents: () => [{
        eventId: "unexpected", eventType: "realized_pnl", source: "okx_demo_fills",
        occurredAt: 1, pnlUsdt: 1, details: { instrumentId: "BTC-USDT-SWAP" }
      }]
    };
    assert.throws(() => auditOkxDemoImportIntegrity({ mode: "demo", ledger: tamperedView }),
      /IMPORT_INTEGRITY_PNL_EVENT_COUNT_MISMATCH/);
  } finally {
    ledger.close();
    rmSync(temp.directory, { recursive: true, force: true });
  }
});

test("fails closed for incomplete or untrusted audit requests", () => {
  assert.throws(() => auditOkxDemoImportIntegrity({ mode: "live", ledger: {} }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => auditOkxDemoImportIntegrity({ mode: "demo", ledger: {} }), /IMPORT_INTEGRITY_LEDGER_REQUIRED/);
});


test("audits persisted account bills and reconciles cash without double-counting trading PnL", () => {
  const temp = setup();
  const ledger = temp.open();
  const openingTime = 1799999990000;
  const closingTime = 1799999999000;
  const rawBills = [
    { ccy: "USDT", billId: "900", ts: "1799999991000", type: "1", subType: "11", balChg: "10", from: "6", to: "18" },
    { ccy: "USDT", billId: "899", ts: "1799999992000", type: "2", subType: "5", balChg: "-0.1" },
    { ccy: "USDT", billId: "898", ts: "1799999993000", type: "8", subType: "173", balChg: "-0.02" }
  ];
  const catalog = {
    source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
    data: [
      { type: "1", typeDesc: "Transfer", subTypeDetails: [{ subType: "11", subTypeDesc: "Transfer in" }] },
      { type: "2", typeDesc: "Trade", subTypeDetails: [{ subType: "5", subTypeDesc: "Close long" }] },
      { type: "8", typeDesc: "Funding fee", subTypeDetails: [{ subType: "173", subTypeDesc: "Funding fee expense" }] }
    ]
  };
  const snapshot = (cashBal, uTime) => ({
    source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
    data: [{ details: [{ ccy: "USDT", cashBal: String(cashBal), uTime: String(uTime) }] }]
  });
  try {
    seedCompleteEmptyStreams(ledger, false);
    ledger.commitAccountBillsImportPage({
      streamKey: "okx_demo_account_bills:USDT", records: rawBills,
      cursorBillId: "898", complete: true, committedAt: 1800000001000
    });

    const audit = auditOkxDemoImportIntegrity({ mode: "demo", ledger });
    assert.equal(audit.status, "PASS");
    assert.equal(audit.complete, true);
    assert.equal(audit.accountBillsStream.rows, 3);
    assert.equal(audit.totalAccountBillRecords, 3);

    const classification = classifyPersistedOkxDemoAccountBills({
      mode: "demo", ledger, subtypeCatalog: catalog
    });
    assert.equal(classification.historyComplete, true);
    assert.equal(classification.realizedPnlEmitted, false);
    assert.deepEqual(classification.items.map(item => item.classification), [
      "TRANSFER_NON_PNL",
      "TRADE_BILL_REQUIRES_FILL_RECONCILIATION",
      "FUNDING_FEE_REQUIRES_DEDUPLICATION"
    ]);

    const cash = reconcileOkxDemoCashBalanceFromLedger({
      mode: "demo", ledger,
      openingSnapshot: snapshot(50, openingTime),
      closingSnapshot: snapshot(59.88, closingTime)
    });
    assert.equal(cash.status, "ACCOUNT_BILLS_FRESHNESS_UNVERIFIED");
    assert.ok(Math.abs(cash.differenceUsdt) < 1e-9);
    assert.equal(cash.billCount, 3);
    assert.equal(cash.riskEngineEligible, false);
    assert.equal(ledger.getEvents({ eventType: "realized_pnl" }).length, 0);
  } finally {
    ledger.close();
    rmSync(temp.directory, { recursive: true, force: true });
  }
});
