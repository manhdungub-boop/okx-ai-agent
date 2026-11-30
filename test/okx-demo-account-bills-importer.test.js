import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoAccountBills } from "../src/okx-demo-account-bills-importer.js";

const tagged=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
const row=(billId,type="1",subType="11",balChg="1")=>({
  ccy:"USDT",billId:String(billId),ts:"1799999999000",
  type,subType,balChg, ...(type==="1"?{from:"6",to:"18"}:{})
});
function fixture() {
  const directory=mkdtempSync(join(tmpdir(),"okx-account-bills-import-"));
  const filename=join(directory,"ledger.sqlite");
  const ledger=new SqliteStrategyLedger({filename});
  return {directory,ledger,cleanup(){ledger.close();rmSync(directory,{recursive:true,force:true});}};
}

test("streams each raw USDT bills page atomically and resumes after the committed cursor",async()=>{
  const f=fixture();let now=1800000000000;const calls=[];
  const pages=[
    [row("900"),row("899","2","1","-0.1")],
    [row("898","8","173","-0.02")],
    []
  ];
  const accountClient={getAccountBillsHistory:async args=>{
    calls.push(args);
    return tagged(pages.shift()??[]);
  }};
  const first=await syncOkxDemoAccountBills({
    mode:"demo",accountClient,ledger:f.ledger,limit:2,maxPagesPerRun:1,clock:()=>now++
  });
  assert.equal(first.complete,false);
  assert.equal(first.cursorBillId,"899");
  assert.equal(first.rowsCommitted,2);
  const second=await syncOkxDemoAccountBills({
    mode:"demo",accountClient,ledger:f.ledger,limit:2,maxPagesPerRun:2,clock:()=>now++
  });
  assert.equal(second.complete,true);
  assert.equal(second.rowsCommitted,3);
  assert.deepEqual(calls.map(x=>x.after),[undefined,"899"]);
  assert.equal(f.ledger.getAccountBills().length,3);
  assert.equal(f.ledger.getAccountBills({billType:"8",billSubType:"173"}).length,1);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,0);
  assert.equal(f.ledger.getAccountBillsCheckpointAudit().length,2);
  f.cleanup();
});

test("skips an already complete stream without making exchange calls",async()=>{
  const f=fixture();
  await f.ledger.commitAccountBillsImportPage({
    records:[row("100")],cursorBillId:"100",complete:true,committedAt:1
  });
  const result=await syncOkxDemoAccountBills({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>{throw Error("must not fetch");}},
    ledger:f.ledger
  });
  assert.equal(result.skipped,true);
  assert.equal(result.complete,true);
  f.cleanup();
});

test("marks an empty initial history complete and preserves a null cursor",async()=>{
  const f=fixture();
  const result=await syncOkxDemoAccountBills({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([])},
    ledger:f.ledger,clock:()=>10
  });
  assert.equal(result.complete,true);
  assert.equal(result.cursorBillId,null);
  assert.equal(f.ledger.getAccountBillsCheckpoint().complete,true);
  f.cleanup();
});

test("rejects Live, invalid configuration, untrusted pages and non-advancing cursors",async()=>{
  const f=fixture();
  await assert.rejects(()=>syncOkxDemoAccountBills({
    mode:"live",accountClient:{getAccountBillsHistory:async()=>tagged([])},ledger:f.ledger
  }),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoAccountBills({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([])},ledger:f.ledger,limit:101
  }),/INVALID_HISTORY_LIMIT/);
  await assert.rejects(()=>syncOkxDemoAccountBills({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>({data:[]})},ledger:f.ledger
  }),/ACCOUNT_BILLS_ENVELOPE_INVALID/);
  await f.ledger.commitAccountBillsImportPage({
    records:[row("100")],cursorBillId:"100",complete:false,committedAt:1
  });
  await assert.rejects(()=>syncOkxDemoAccountBills({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([row("101")])},
    ledger:f.ledger,clock:()=>2
  }),/ACCOUNT_BILL/);
  f.cleanup();
});


test("does not accept caller time filters that could silently truncate a resumed import",async()=>{
 const f=fixture();const calls=[];
 const accountClient={getAccountBillsHistory:async args=>{
  calls.push(args);
  return tagged(calls.length===1?[row("500"),row("499")]:[]);
 }};
 const result=await syncOkxDemoAccountBills({
  mode:"demo",accountClient,ledger:f.ledger,limit:2,maxPagesPerRun:2,
  begin:"1790000000000",end:"1799999999999",clock:()=>20
 });
 assert.equal(result.complete,true);
 assert.equal(calls.length,2);
 assert.ok(calls.every(args=>!("begin" in args)&&!("end" in args)));
 assert.equal(f.ledger.getAccountBills().length,2);
 f.cleanup();
});


test("labels a completed account-bills import as complete only within the documented three-month endpoint window",async()=>{
  const records=[{ccy:"USDT",billId:"900",ts:"1799999999000",type:"1",subType:"11",balChg:"1"}];
  const ledger=makeLedger();
  const result=await syncOkxDemoAccountBills({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged(records)},
    ledger,clock:()=>1800000000000
  });
  assert.equal(result.historyScope,"OKX_ACCOUNT_BILLS_ARCHIVE_LAST_3_MONTHS");
  assert.equal(result.completeMeans,"PAGINATION_COMPLETE_WITHIN_EXCHANGE_ENDPOINT_RETENTION_ONLY");
});
