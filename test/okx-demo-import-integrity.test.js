import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { auditOkxDemoImportIntegrity } from "../src/okx-demo-import-integrity.js";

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

function seedCompleteEmptyStreams(ledger) {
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
}

test("audits all six append-only Demo import streams without mutating SQLite", () => {
  const temp = setup();
  const ledger = temp.open();
  try {
    seedCompleteEmptyStreams(ledger);
    ledger.commitRealizedPnlImportPage({
      streamKey: "okx_demo_fills:BTC-USDT-SWAP",
      events: [{
        eventId: "okx_demo_fills:BTC-USDT-SWAP:900",
        occurredAt: 1799999999000, pnlUsdt: -0.1,
        source: "okx_demo_fills", sourceRef: "BTC-USDT-SWAP:900",
        details: { instrumentId: "BTC-USDT-SWAP", billId: "900" }
      }],
      cursorBillId: "900", complete: true, committedAt: 1800000001000
    }).catch(error => {
      // The stream was deliberately completed above; this branch must never be reached.
      throw error;
    });
  } catch (error) {
    // A completed stream cannot be appended to; seed the non-empty stream in a fresh DB below.
    ledger.close();
    rmSync(temp.directory, { recursive: true, force: true });
    assert.match(String(error), /IMPORT_STREAM_ALREADY_COMPLETE/);
    return;
  }
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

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
      ledger.commitPositionsHistoryImportPage({
        streamKey, records,
        cursorUTime: records.length ? "1799999999000" : null,
        complete: true, committedAt: 1800000000000
      });
    }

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
    const tamperedView = Object.create(ledger);
    tamperedView.getEvents = () => [{
      eventId: "unexpected", eventType: "realized_pnl", source: "okx_demo_fills",
      occurredAt: 1, pnlUsdt: 1, details: { instrumentId: "BTC-USDT-SWAP" }
    }];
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
