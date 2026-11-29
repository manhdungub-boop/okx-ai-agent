import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";

const makeDb = () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-strategy-ledger-"));
  const filename = join(directory, "strategy.sqlite");
  return { directory, filename, open: () => new SqliteStrategyLedger({ filename }) };
};
const seed = ledger => {
  ledger.appendRealizedPnl({eventId:"fill-1",occurredAt:1000,pnlUsdt:-0.2,source:"exchange-import",sourceRef:"trade-001"});
  ledger.appendRealizedPnl({eventId:"fill-2",occurredAt:2000,pnlUsdt:0.5,source:"exchange-import",sourceRef:"trade-002"});
  ledger.appendRealizedPnl({eventId:"fill-3",occurredAt:3000,pnlUsdt:-0.3,source:"exchange-import",sourceRef:"trade-003"});
  ledger.appendRealizedPnl({eventId:"fill-4",occurredAt:9000,pnlUsdt:-0.4,source:"exchange-import",sourceRef:"trade-004"});
  ledger.appendEquitySnapshot({eventId:"eq-1",occurredAt:1000,equityUsdt:50,source:"demo-account",sourceRef:"snapshot-001"});
  ledger.appendEquitySnapshot({eventId:"eq-2",occurredAt:4000,equityUsdt:49,source:"demo-account",sourceRef:"snapshot-002"});
  ledger.appendEquitySnapshot({eventId:"eq-3",occurredAt:8000,equityUsdt:48.5,source:"demo-account",sourceRef:"snapshot-003"});
};

test("calculates conservative gross realized losses and peak-to-trough drawdown",()=>{
  const temp=makeDb();const ledger=temp.open();seed(ledger);
  const m=ledger.getRiskMetrics({now:10000,dayStart:0,weekStart:0,initialEquityUsdt:50,maxSnapshotAgeMs:3000});
  assert.equal(m.dailyRealizedLossUsdt,0.9);
  assert.equal(m.weeklyRealizedLossUsdt,0.9);
  assert.equal(m.strategyDrawdownUsdt,1.5);
  assert.equal(m.currentDrawdownUsdt,1.5);
  assert.equal(m.currentEquityUsdt,48.5);
  assert.equal(m.source,"SQLITE_STRATEGY_LEDGER");
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("respects explicit day and week window boundaries",()=>{
  const temp=makeDb();const ledger=temp.open();seed(ledger);
  const m=ledger.getRiskMetrics({now:10000,dayStart:2500,weekStart:1500,initialEquityUsdt:50,maxSnapshotAgeMs:3000});
  assert.equal(m.dailyRealizedLossUsdt,0.7);
  assert.equal(m.weeklyRealizedLossUsdt,0.7);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("requires a fresh equity snapshot and valid explicit windows",()=>{
  const temp=makeDb();const ledger=temp.open();
  assert.throws(()=>ledger.getRiskMetrics({now:1000,dayStart:0,weekStart:0,initialEquityUsdt:50}),/EQUITY_SNAPSHOT_REQUIRED/);
  ledger.appendEquitySnapshot({eventId:"eq",occurredAt:100,equityUsdt:50,source:"demo",sourceRef:"snap"});
  assert.throws(()=>ledger.getRiskMetrics({now:1000,dayStart:0,weekStart:0,initialEquityUsdt:50,maxSnapshotAgeMs:10}),/EQUITY_SNAPSHOT_STALE/);
  assert.throws(()=>ledger.getRiskMetrics({now:1000,dayStart:2000,weekStart:0,initialEquityUsdt:50}),/INVALID_RISK_METRICS_WINDOW/);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("event ids are idempotent only for byte-equivalent business records",()=>{
  const temp=makeDb();const ledger=temp.open();
  const event={eventId:"fill-unique",occurredAt:100,pnlUsdt:-0.25,source:"exchange",sourceRef:"fill-123",details:{instrument:"BTC-USDT-SWAP"}};
  assert.equal(ledger.appendRealizedPnl(event).appended,true);
  assert.equal(ledger.appendRealizedPnl(event).duplicate,true);
  assert.throws(()=>ledger.appendRealizedPnl({...event,pnlUsdt:-0.5}),/LEDGER_EVENT_ID_COLLISION/);
  assert.equal(ledger.getEvents().length,1);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rejects duplicate exchange source references even when caller changes event id",()=>{
  const temp=makeDb();const ledger=temp.open();
  ledger.appendRealizedPnl({eventId:"fill-a",occurredAt:100,pnlUsdt:-0.1,source:"exchange",sourceRef:"trade-same"});
  assert.throws(()=>ledger.appendRealizedPnl({eventId:"fill-b",occurredAt:101,pnlUsdt:-0.1,source:"exchange",sourceRef:"trade-same"}));
  assert.equal(ledger.getEvents().length,1);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("ledger events survive reopening and audit triggers block mutation",()=>{
  const temp=makeDb();let ledger=temp.open();
  ledger.appendRealizedPnl({eventId:"fill-persist",occurredAt:100,pnlUsdt:-0.1,source:"exchange",sourceRef:"trade-persist"});
  ledger.close();ledger=temp.open();
  assert.equal(ledger.getEvents()[0].eventId,"fill-persist");
  ledger.close();
  const db=new DatabaseSync(temp.filename);
  assert.throws(()=>db.prepare("UPDATE strategy_ledger_events SET pnl_usdt=0 WHERE event_id=?").run("fill-persist"));
  assert.throws(()=>db.prepare("DELETE FROM strategy_ledger_events WHERE event_id=?").run("fill-persist"));
  db.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rejects invalid event payloads and untrusted numeric values",()=>{
  const temp=makeDb();const ledger=temp.open();
  assert.throws(()=>ledger.appendRealizedPnl({eventId:"x",occurredAt:1,pnlUsdt:NaN,source:"s",sourceRef:"r"}),/INVALID_REALIZED_PNL_EVENT/);
  assert.throws(()=>ledger.appendEquitySnapshot({eventId:"x",occurredAt:1,equityUsdt:0,source:"s",sourceRef:"r"}),/INVALID_EQUITY_SNAPSHOT/);
  assert.throws(()=>ledger.appendRealizedPnl({eventId:"x",occurredAt:1,pnlUsdt:1,source:"s",sourceRef:"r",details:[]}),/INVALID_LEDGER_DETAILS/);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});


const importEvent = (billId, pnlUsdt=-0.01, source="okx_demo_fills", instrumentId="BTC-USDT-SWAP") => ({
  eventId: source + ":" + instrumentId + ":" + billId,
  occurredAt: 1799999999000,
  pnlUsdt,
  source,
  sourceRef: instrumentId + ":" + billId,
  details: { instrumentId, billId }
});

test("commits import ledger rows and cursor checkpoint atomically and survives reopen",()=>{
  const temp=makeDb();let ledger=temp.open();
  const first=ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",
    events:[importEvent("100"),importEvent("99")],
    cursorBillId:"99",complete:false,committedAt:1800000000000
  });
  assert.equal(first.appended,2);
  assert.equal(first.pagesCommitted,1);
  assert.equal(ledger.getImportCheckpoint("okx_demo_fills:BTC-USDT-SWAP").cursorBillId,"99");
  ledger.close();ledger=temp.open();
  const second=ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",
    events:[importEvent("98")],
    cursorBillId:"98",complete:true,committedAt:1800000001000
  });
  assert.equal(second.complete,true);
  assert.equal(second.rowsCommitted,3);
  assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,3);
  assert.deepEqual(ledger.getImportCheckpointAudit("okx_demo_fills:BTC-USDT-SWAP").map(x=>x.cursorBillId),["99","98"]);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rolls back every page event when any ledger append fails before checkpoint update",()=>{
  const temp=makeDb();const ledger=temp.open();
  ledger.appendRealizedPnl({eventId:"collision",occurredAt:10,pnlUsdt:-1,source:"other",sourceRef:"existing"});
  assert.throws(()=>ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",
    events:[importEvent("200"),{...importEvent("199"),eventId:"collision"}],
    cursorBillId:"199",complete:false,committedAt:20
  }),/LEDGER_EVENT_ID_COLLISION/);
  assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,1);
  assert.equal(ledger.getImportCheckpoint("okx_demo_fills:BTC-USDT-SWAP"),null);
  assert.equal(ledger.getImportCheckpointAudit("okx_demo_fills:BTC-USDT-SWAP").length,0);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rejects wrong stream, non-advancing cursor and writes after completion",()=>{
  const temp=makeDb();const ledger=temp.open();
  assert.throws(()=>ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",
    events:[importEvent("300",-.01,"okx_demo_funding")],
    cursorBillId:"300",complete:false,committedAt:1
  }),/IMPORT_EVENT_STREAM_MISMATCH/);
  ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",events:[importEvent("300")],
    cursorBillId:"300",complete:false,committedAt:2
  });
  assert.throws(()=>ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",events:[importEvent("301")],
    cursorBillId:"301",complete:false,committedAt:3
  }),/IMPORT_CURSOR_NOT_ADVANCING/);
  ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",events:[importEvent("299")],
    cursorBillId:"299",complete:true,committedAt:4
  });
  assert.throws(()=>ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",events:[],
    cursorBillId:null,complete:true,committedAt:5
  }),/IMPORT_STREAM_ALREADY_COMPLETE/);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("checkpoint audit is append-only and non-final pages require a cursor",()=>{
  const temp=makeDb();const ledger=temp.open();
  assert.throws(()=>ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",events:[],
    cursorBillId:null,complete:false,committedAt:1
  }),/INVALID_IMPORT_CHECKPOINT/);
  ledger.commitRealizedPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",events:[],
    cursorBillId:null,complete:true,committedAt:2
  });
  const db=new DatabaseSync(temp.filename);
  assert.throws(()=>db.prepare("UPDATE strategy_import_checkpoint_audit SET complete=0 WHERE stream_key=?").run("okx_demo_fills:BTC-USDT-SWAP"));
  assert.throws(()=>db.prepare("DELETE FROM strategy_import_checkpoint_audit WHERE stream_key=?").run("okx_demo_fills:BTC-USDT-SWAP"));
  db.close();ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});
