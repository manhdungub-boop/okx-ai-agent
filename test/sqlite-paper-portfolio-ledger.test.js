import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";

const setup = () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-paper-portfolio-"));
  const filename = join(directory, "paper.sqlite");
  return { directory, filename, open: () => new SqlitePaperPortfolioLedger({ filename }) };
};
const fill = (overrides={}) => ({
  eventId:"fill-1", executionId:"order-1", occurredAt:1000,
  instrument:"BTC-USDT-SWAP", side:"buy", quantity:2, contractValue:1, price:100,
  feesUsdt:0.1, fundingUsdt:0, ...overrides
});
const cleanup = (db,temp) => { db.close(); rmSync(temp.directory,{recursive:true,force:true}); };

test("replays fills into weighted position and mark-to-market PnL",()=>{
  const temp=setup(),db=temp.open();
  db.recordFill(fill());
  db.recordFill(fill({eventId:"fill-2",executionId:"order-2",side:"buy",quantity:1,price:110,feesUsdt:0.05}));
  const p=db.getPortfolio({marks:{"BTC-USDT-SWAP":120}});
  assert.equal(p.positions["BTC-USDT-SWAP"].quantity,3);
  assert.equal(p.positions["BTC-USDT-SWAP"].averageEntryPrice,103.33333333333333);
  assert.ok(Math.abs(p.realizedPnlUsdt + 0.15)<1e-9);
  assert.ok(Math.abs(p.unrealizedPnlUsdt-50)<1e-9);
  cleanup(db,temp);
});

test("realizes PnL correctly when a position is reduced, closed and reversed",()=>{
  const temp=setup(),db=temp.open();
  db.recordFill(fill({feesUsdt:0}));
  db.recordFill(fill({eventId:"sell-half",executionId:"order-2",side:"sell",quantity:1,price:110,feesUsdt:0}));
  assert.equal(db.getPortfolio({marks:{"BTC-USDT-SWAP":110}}).positions["BTC-USDT-SWAP"].quantity,1);
  assert.equal(db.getPortfolio({marks:{"BTC-USDT-SWAP":110}}).realizedPnlUsdt,10);
  db.recordFill(fill({eventId:"reverse",executionId:"order-3",side:"sell",quantity:2,price:90,feesUsdt:0}));
  const p=db.getPortfolio({marks:{"BTC-USDT-SWAP":90}});
  assert.equal(p.positions["BTC-USDT-SWAP"].quantity,-1);
  assert.equal(p.positions["BTC-USDT-SWAP"].averageEntryPrice,90);
  assert.equal(p.realizedPnlUsdt,0);
  cleanup(db,temp);
});

test("event replay is idempotent only for an identical event and rejects collisions",()=>{
  const temp=setup(),db=temp.open(),event=fill();
  assert.equal(db.recordFill(event).appended,true);
  assert.equal(db.recordFill(event).duplicate,true);
  assert.throws(()=>db.recordFill({...event,price:101}),/PAPER_EVENT_ID_COLLISION/);
  assert.equal(db.getAuditEvents().length,1);
  cleanup(db,temp);
});

test("portfolio survives process restart and audit records are immutable",()=>{
  const temp=setup();let db=temp.open();
  db.recordFill(fill());db.close();db=temp.open();
  assert.equal(db.getPortfolio({marks:{"BTC-USDT-SWAP":105}}).totalPnlUsdt,9.9);
  db.close();
  const raw=new DatabaseSync(temp.filename);
  assert.throws(()=>raw.prepare("UPDATE paper_portfolio_events SET occurred_at=0 WHERE event_id=?").run("fill-1"));
  assert.throws(()=>raw.prepare("DELETE FROM paper_portfolio_events WHERE event_id=?").run("fill-1"));
  raw.close();rmSync(temp.directory,{recursive:true,force:true});
});

test("kill switch persists, blocks fills and requires explicit resume phrase",()=>{
  const temp=setup(),db=temp.open();
  db.halt({eventId:"halt-1",occurredAt:1100,reason:"Daily loss threshold"});
  assert.equal(db.getPortfolio().halted,true);
  assert.throws(()=>db.recordFill(fill({eventId:"fill-blocked"})),/PAPER_KILL_SWITCH_ACTIVE/);
  assert.throws(()=>db.resume({eventId:"resume-bad",occurredAt:1200,actor:"operator",reason:"reviewed",confirmationPhrase:"yes"}),/PAPER_RESUME_CONFIRMATION_REQUIRED/);
  db.resume({eventId:"resume-1",occurredAt:1300,actor:"operator",reason:"risk reviewed",confirmationPhrase:"RESUME PAPER"});
  assert.equal(db.getPortfolio().halted,false);
  assert.equal(db.recordFill(fill({eventId:"fill-after-resume"})).appended,true);
  cleanup(db,temp);
});

test("requires fresh mark for each open position and validates fill fields",()=>{
  const temp=setup(),db=temp.open();
  db.recordFill(fill());
  assert.throws(()=>db.getPortfolio(),/FRESH_MARK_REQUIRED/);
  assert.throws(()=>db.recordFill(fill({quantity:0})),/INVALID_PAPER_FILL/);
  cleanup(db,temp);
});

test("serializes writes across independent SQLite connections and preserves Kill Switch after restart",()=>{
  const temp=setup();
  let first=temp.open(),second=temp.open();
  const event=fill({eventId:"shared-fill",executionId:"shared-order"});
  assert.equal(first.recordFill(event).appended,true);
  assert.equal(second.recordFill(event).duplicate,true);
  assert.throws(()=>second.recordFill({...event,price:101}),/PAPER_EVENT_ID_COLLISION/);
  second.halt({eventId:"shared-halt",occurredAt:2000,reason:"risk supervisor"});
  assert.throws(()=>first.recordFill(fill({eventId:"after-halt",executionId:"after-halt"})),/PAPER_KILL_SWITCH_ACTIVE/);
  first.close();second.close();
  first=temp.open();
  assert.equal(first.getControlState().halted,true);
  assert.equal(first.getAuditEvents().length,2);
  first.close();rmSync(temp.directory,{recursive:true,force:true});
});


test("equity snapshots are append-only, idempotent, ordered and survive reopen",()=>{
  const temp=setup();let db=temp.open();
  db.recordFill(fill({occurredAt:1000,feesUsdt:0}));
  const first={snapshotId:"eq-1",occurredAt:1100,marks:{"BTC-USDT-SWAP":100},
    markSource:"TEST_MARK_FEED",marksAsOf:1090,initialEquityUsdt:1000};
  assert.equal(db.recordEquitySnapshot(first).appended,true);
  assert.equal(db.recordEquitySnapshot(first).duplicate,true);
  assert.throws(()=>db.recordEquitySnapshot({...first,initialEquityUsdt:2000}),/PAPER_EQUITY_SNAPSHOT_ID_COLLISION/);
  assert.throws(()=>db.recordEquitySnapshot({...first,snapshotId:"stale",marksAsOf:1200}),/INVALID_PAPER_EQUITY_SNAPSHOT/);
  assert.throws(()=>db.recordEquitySnapshot({...first,snapshotId:"old",occurredAt:1050,marksAsOf:1040}),/PAPER_EQUITY_SNAPSHOT_OUT_OF_ORDER/);
  db.close();db=temp.open();
  assert.equal(db.getEquitySnapshots().length,1);
  assert.equal(db.getEquitySnapshots()[0].equityUsdt,1000);
  db.close();
  const raw=new DatabaseSync(temp.filename);
  assert.throws(()=>raw.prepare("UPDATE paper_equity_snapshots SET equity_usdt=1 WHERE snapshot_id=?").run("eq-1"));
  assert.throws(()=>raw.prepare("DELETE FROM paper_equity_snapshots WHERE snapshot_id=?").run("eq-1"));
  raw.close();rmSync(temp.directory,{recursive:true,force:true});
});


test("signed funding supports both payments and receipts in realized PnL",()=>{
  const temp=setup(),db=temp.open();
  db.recordFill(fill({eventId:"funding-paid",feesUsdt:0,fundingUsdt:0.25}));
  assert.equal(db.getPortfolio({marks:{"BTC-USDT-SWAP":100}}).realizedPnlUsdt,-0.25);
  db.recordFill(fill({eventId:"funding-received",executionId:"order-2",feesUsdt:0,fundingUsdt:-0.4}));
  const portfolio=db.getPortfolio({marks:{"BTC-USDT-SWAP":100}});
  assert.ok(Math.abs(portfolio.realizedPnlUsdt-0.15)<1e-9);
  assert.ok(Math.abs(portfolio.fundingUsdt+0.15)<1e-9);
  assert.throws(()=>db.recordFill(fill({eventId:"invalid-funding",fundingUsdt:Infinity})),/INVALID_PAPER_FILL/);
  cleanup(db,temp);
});

test("marks and realized PnL use contract face value, and reject multiplier changes while open",()=>{
  const temp=setup(),db=temp.open();
  db.recordFill(fill({contractValue:0.01,feesUsdt:0}));
  const open=db.getPortfolio({marks:{"BTC-USDT-SWAP":110}});
  assert.ok(Math.abs(open.unrealizedPnlUsdt-0.2)<1e-12);
  assert.throws(()=>db.recordFill(fill({eventId:"bad-multiplier",executionId:"order-2",
    contractValue:0.1,side:"buy",feesUsdt:0})),/PAPER_CONTRACT_VALUE_CHANGED/);
  db.recordFill(fill({eventId:"close",executionId:"close-order",contractValue:0.01,
    side:"sell",price:110,feesUsdt:0}));
  assert.ok(Math.abs(db.getPortfolio().realizedPnlUsdt-0.2)<1e-12);
  db.recordFill(fill({eventId:"reopen-new-spec",executionId:"new-spec-order",
    contractValue:0.1,side:"buy",feesUsdt:0}));
  assert.equal(db.getPortfolio({marks:{"BTC-USDT-SWAP":110}}).positions["BTC-USDT-SWAP"].contractValue,0.1);
  cleanup(db,temp);
});
