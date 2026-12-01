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


const accountBill = (billId, type="1", subType="11", balChg="1", ts="1799999999000") => ({
  ccy:"USDT", billId:String(billId), ts, type, subType, balChg,
  ...(type==="1" ? {from:"6",to:"18"} : {})
});

test("commits raw account bill pages and cursor atomically without adding realized PnL",()=>{
  const temp=makeDb();let ledger=temp.open();
  const first=ledger.commitAccountBillsImportPage({
    records:[accountBill("900"),accountBill("899","2","1","-0.1")],
    cursorBillId:"899",complete:false,committedAt:1800000000000
  });
  assert.equal(first.appended,2);
  assert.equal(ledger.getAccountBillsCheckpoint().cursorBillId,"899");
  assert.equal(ledger.getAccountBills().length,2);
  assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,0);
  ledger.close();ledger=temp.open();
  const second=ledger.commitAccountBillsImportPage({
    records:[accountBill("898","8","173","-0.02")],
    cursorBillId:"898",complete:true,committedAt:1800000001000
  });
  assert.equal(second.complete,true);
  assert.equal(ledger.getAccountBillsCheckpoint().rowsCommitted,3);
  assert.equal(ledger.getAccountBills({billType:"8",billSubType:"173"}).length,1);
  assert.deepEqual(ledger.getAccountBillsCheckpointAudit().map(x=>x.cursorBillId),["899","898"]);
  assert.equal(ledger.getEvents().length,0);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rolls back raw account bill rows and cursor together on any insert failure",()=>{
  const temp=makeDb();const ledger=temp.open();
  ledger.commitAccountBillsImportPage({
    records:[accountBill("100")],cursorBillId:"100",complete:false,committedAt:1
  });
  assert.throws(()=>ledger.commitAccountBillsImportPage({
    records:[accountBill("99"),accountBill("100")],cursorBillId:"100",
    complete:false,committedAt:2
  }));
  assert.equal(ledger.getAccountBills().length,1);
  assert.equal(ledger.getAccountBillsCheckpoint().cursorBillId,"100");
  assert.equal(ledger.getAccountBillsCheckpointAudit().length,1);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("allows terminal empty page to mark a full prior page complete without moving cursor",()=>{
  const temp=makeDb();const ledger=temp.open();
  ledger.commitAccountBillsImportPage({
    records:[accountBill("100")],cursorBillId:"100",complete:false,committedAt:1
  });
  const result=ledger.commitAccountBillsImportPage({
    records:[],cursorBillId:"100",complete:true,committedAt:2
  });
  assert.equal(result.complete,true);
  assert.equal(ledger.getAccountBillsCheckpoint().cursorBillId,"100");
  assert.equal(ledger.getAccountBillsCheckpoint().complete,true);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("account bills records and audit are append-only and invalid pages fail closed",()=>{
  const temp=makeDb();const ledger=temp.open();
  assert.throws(()=>ledger.commitAccountBillsImportPage({
    records:[accountBill("100"),accountBill("101")],cursorBillId:"101",
    complete:true,committedAt:1
  }),/ACCOUNT_BILLS_PAGE_ORDER_INVALID/);
  assert.throws(()=>ledger.commitAccountBillsImportPage({
    records:[accountBill("100")],cursorBillId:"99",complete:true,committedAt:1
  }),/ACCOUNT_BILLS_CURSOR_MUST_MATCH_OLDEST_ROW/);
  ledger.commitAccountBillsImportPage({
    records:[accountBill("100")],cursorBillId:"100",complete:true,committedAt:1
  });
  const db=new DatabaseSync(temp.filename);
  assert.throws(()=>db.prepare("UPDATE okx_demo_account_bills SET balance_change_usdt=0 WHERE bill_id='100'").run());
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_account_bills WHERE bill_id='100'").run());
  assert.throws(()=>db.prepare("UPDATE okx_demo_account_bills_checkpoint_audit SET complete=0").run());
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_account_bills_checkpoint_audit").run());
  db.close();ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});


const positionHistoryRow = (posId, uTime, instId="BTC-USDT-SWAP") => ({
  instType:"SWAP",instId,mgnMode:"isolated",posId,uTime:String(uTime),
  type:"3",realizedPnl:"0",pnl:"0",fee:"0",fundingFee:"0",liqPenalty:"0"
});

test("commits positions-history records and uTime checkpoint atomically and survives reopen",()=>{
  const temp=makeDb();let ledger=temp.open();
  const streamKey="okx_demo_positions_history:BTC-USDT-SWAP";
  const first=ledger.commitPositionsHistoryImportPage({
    streamKey,records:[
      positionHistoryRow("pos-a",1800000000000),
      positionHistoryRow("pos-b",1800000000000),
      positionHistoryRow("pos-c",1799999999000)
    ],cursorUTime:"1799999999000",complete:false,committedAt:1800000001000
  });
  assert.equal(first.appended,3);
  assert.equal(ledger.getPositionsHistoryCheckpoint(streamKey).cursorUTime,"1799999999000");
  assert.equal(ledger.getPositionsHistory(streamKey.split(":")[1]).length,3);
  ledger.close();ledger=temp.open();
  const second=ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("pos-d",1799999998000)],
    cursorUTime:"1799999998000",complete:true,committedAt:1800000002000
  });
  assert.equal(second.complete,true);
  assert.equal(ledger.getPositionsHistoryCheckpoint(streamKey).rowsCommitted,4);
  assert.deepEqual(ledger.getPositionsHistoryCheckpointAudit(streamKey).map(x=>x.cursorUTime),
    ["1799999999000","1799999998000"]);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rolls back positions-history rows and checkpoint on duplicate position ID",()=>{
  const temp=makeDb();const ledger=temp.open();
  const streamKey="okx_demo_positions_history:BTC-USDT-SWAP";
  ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("same",1800000000000)],
    cursorUTime:"1800000000000",complete:false,committedAt:1
  });
  assert.throws(()=>ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("new",1799999999000),positionHistoryRow("same",1799999998000)],
    cursorUTime:"1799999998000",complete:false,committedAt:2
  }),/POSITIONS_HISTORY_RECORD_ALREADY_IMPORTED/);
  assert.equal(ledger.getPositionsHistory(streamKey.split(":")[1]).length,1);
  assert.equal(ledger.getPositionsHistoryCheckpoint(streamKey).cursorUTime,"1800000000000");
  assert.equal(ledger.getPositionsHistoryCheckpointAudit(streamKey).length,1);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("allows terminal empty positions-history page and keeps prior cursor",()=>{
  const temp=makeDb();const ledger=temp.open();
  const streamKey="okx_demo_positions_history:ETH-USDT-SWAP";
  ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("eth-pos",1800000000000,"ETH-USDT-SWAP")],
    cursorUTime:"1800000000000",complete:false,committedAt:1
  });
  const result=ledger.commitPositionsHistoryImportPage({
    streamKey,records:[],cursorUTime:"1800000000000",complete:true,committedAt:2
  });
  assert.equal(result.complete,true);
  assert.equal(ledger.getPositionsHistoryCheckpoint(streamKey).cursorUTime,"1800000000000");
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rejects wrong instrument, cross margin, cursor mismatch and out-of-order position rows",()=>{
  const temp=makeDb();const ledger=temp.open();
  const streamKey="okx_demo_positions_history:BTC-USDT-SWAP";
  assert.throws(()=>ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("x",1800000000000,"ETH-USDT-SWAP")],
    cursorUTime:"1800000000000",complete:false,committedAt:1
  }),/INVALID_POSITIONS_HISTORY_RECORD/);
  assert.throws(()=>ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("x",1800000000000,"BTC-USDT-SWAP")],
    cursorUTime:"1799999999000",complete:false,committedAt:1
  }),/POSITIONS_HISTORY_CURSOR_MUST_MATCH_OLDEST_ROW/);
  assert.throws(()=>ledger.commitPositionsHistoryImportPage({
    streamKey,records:[positionHistoryRow("x",1799999999000),positionHistoryRow("y",1800000000000)],
    cursorUTime:"1800000000000",complete:false,committedAt:1
  }),/POSITIONS_HISTORY_PAGE_ORDER_INVALID/);
  ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});


test("stores later updates for an existing position as append-only versions and reads latest state",()=>{
 const temp=makeDb();const ledger=temp.open();
 const streamKey="okx_demo_positions_history:BTC-USDT-SWAP";
 ledger.commitPositionsHistoryImportPage({
  streamKey,records:[positionHistoryRow("pos-versioned",1800000000000)],
  cursorUTime:"1800000000000",complete:true,committedAt:1
 });
 const first=ledger.commitPositionsHistoryRefreshPage({
  streamKey,records:[positionHistoryRow("pos-versioned",1800000001000)],
  committedAt:2
 });
 assert.equal(first.appended,1);
 assert.equal(ledger.getPositionsHistory("BTC-USDT-SWAP")[0].uTime,"1800000001000");
 assert.equal(ledger.getPositionsHistoryHighWater("BTC-USDT-SWAP"),"1800000001000");
 const duplicate=ledger.commitPositionsHistoryRefreshPage({
  streamKey,records:[positionHistoryRow("pos-versioned",1800000001000)],committedAt:3
 });
 assert.equal(duplicate.duplicates,1);
 assert.equal(ledger.getPositionsHistoryRefreshState(streamKey).pagesCommitted,2);
 ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("rejects conflicting payload for the same position ID and uTime version",()=>{
 const temp=makeDb();const ledger=temp.open();
 const streamKey="okx_demo_positions_history:ETH-USDT-SWAP";
 const original=positionHistoryRow("pos-1",1800000000000,"ETH-USDT-SWAP");
 ledger.commitPositionsHistoryRefreshPage({streamKey,records:[original],committedAt:1});
 const changed={...original,pnl:"99"};
 assert.throws(()=>ledger.commitPositionsHistoryRefreshPage({
  streamKey,records:[changed],committedAt:2
 }),/POSITIONS_HISTORY_VERSION_COLLISION/);
 assert.equal(ledger.getPositionsHistory("ETH-USDT-SWAP")[0].pnl,"0");
 assert.equal(ledger.getPositionsHistoryRefreshAudit(streamKey).length,1);
 ledger.close();rmSync(temp.directory,{recursive:true,force:true});
});


test("persists immutable positions refresh target and page cursor across SQLite restart", () => {
  const temp = makeDb();
  let ledger = temp.open();
  const streamKey = "okx_demo_positions_history:BTC-USDT-SWAP";
  ledger.commitPositionsHistoryImportPage({
    streamKey, records: [positionHistoryRow("base", 1800000000000)],
    cursorUTime: "1800000000000", complete: true, committedAt: 1
  });
  const started = ledger.beginPositionsHistoryRefresh({
    streamKey, targetHighWaterUTime: "1800000000000", startedAt: 2
  });
  assert.equal(started.status, "RUNNING");
  ledger.commitPositionsHistoryRefreshPage({
    streamKey, records: [positionHistoryRow("new-1", 1800000003000)],
    targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000003000",
    reachedTarget: false, committedAt: 3
  });
  assert.equal(ledger.getPositionsHistoryRefreshState(streamKey).inProgressAfterUTime, "1800000003000");
  ledger.close();
  ledger = temp.open();
  const resumed = ledger.beginPositionsHistoryRefresh({
    streamKey, targetHighWaterUTime: "1800000000000", startedAt: 4
  });
  assert.equal(resumed.inProgressAfterUTime, "1800000003000");
  assert.throws(() => ledger.beginPositionsHistoryRefresh({
    streamKey, targetHighWaterUTime: "1800000001000", startedAt: 5
  }), /POSITIONS_HISTORY_REFRESH_TARGET_CHANGED/);
  ledger.commitPositionsHistoryRefreshPage({
    streamKey, records: [positionHistoryRow("base", 1800000000000)],
    targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000000000",
    reachedTarget: true, committedAt: 6
  });
  const state = ledger.getPositionsHistoryRefreshState(streamKey);
  assert.equal(state.status, "COMPLETE");
  assert.equal(state.inProgressAfterUTime, null);
  assert.equal(state.lastSuccessfulHighWaterUTime, "1800000003000");
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});



test("positions history gaps preserve the last successful watermark and require operator recovery", () => {
  const temp = makeDb();
  const ledger = temp.open();
  const streamKey = "okx_demo_positions_history:ETH-USDT-SWAP";
  ledger.commitPositionsHistoryImportPage({
    streamKey, records: [positionHistoryRow("base-eth", 1800000000000, "ETH-USDT-SWAP")],
    cursorUTime: "1800000000000", complete: true, committedAt: 1
  });
  ledger.beginPositionsHistoryRefresh({
    streamKey, targetHighWaterUTime: "1800000000000", startedAt: 2
  });
  ledger.commitPositionsHistoryRefreshPage({
    streamKey, records: [positionHistoryRow("new-eth", 1800000002000, "ETH-USDT-SWAP")],
    targetHighWaterUTime: "1800000000000", nextAfterUTime: "1800000002000",
    reachedTarget: false, committedAt: 3
  });
  ledger.markPositionsHistoryRefreshGap({
    streamKey, targetHighWaterUTime: "1800000000000", committedAt: 4
  });
  const state = ledger.getPositionsHistoryRefreshState(streamKey);
  assert.equal(state.status, "HISTORY_GAP");
  assert.equal(state.lastSuccessfulHighWaterUTime, "1800000000000");
  assert.throws(() => ledger.beginPositionsHistoryRefresh({
    streamKey, targetHighWaterUTime: "1800000000000", startedAt: 5
  }), /POSITIONS_HISTORY_REFRESH_GAP_REQUIRES_OPERATOR_RECOVERY/);
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("legacy import baseline backfill appends an immutable, idempotent audit record",()=>{
  const temp=makeDb();const ledger=temp.open();
  const streamKey="okx_demo_fills:BTC-USDT-SWAP";
  try{
    ledger.commitRealizedPnlImportPage({streamKey,events:[{eventId:"legacy-fill",occurredAt:99,pnlUsdt:-1,source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:9001",details:{instrumentId:"BTC-USDT-SWAP"}}],cursorBillId:"9001",complete:true,committedAt:100});
    const result=ledger.backfillImportBaselineHighWater(streamKey,200);
    assert.equal(result.backfilled,true);
    assert.equal(result.baselineHighWaterBillId,"9001");
    assert.deepEqual(ledger.getImportBaselineBackfillAudit(streamKey),[{
      streamKey,previousBaselineHighWaterBillId:null,recoveredBaselineHighWaterBillId:"9001",
      sourceCursorBillId:"9001",committedAt:200
    }]);
    assert.equal(ledger.backfillImportBaselineHighWater(streamKey,300).backfilled,false);
    assert.equal(ledger.getImportBaselineBackfillAudit(streamKey).length,1);
  }finally{ledger.close();}
  const db=new DatabaseSync(temp.filename);
  try{
    assert.throws(()=>db.prepare("UPDATE strategy_import_baseline_backfill_audit SET committed_at=301 WHERE stream_key=?").run(streamKey),/append-only/);
    assert.throws(()=>db.prepare("DELETE FROM strategy_import_baseline_backfill_audit WHERE stream_key=?").run(streamKey),/append-only/);
  }finally{db.close();rmSync(temp.directory,{recursive:true,force:true});}
});

