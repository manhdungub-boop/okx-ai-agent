import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeOkxDemoFill,
  normalizeOkxDemoFundingBill,
  ingestOkxDemoPnlPage,
  commitOkxDemoPnlImportPage
} from "../src/okx-demo-pnl-normalizer.js";

const fill = overrides => ({
  instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"123456789012345678",tradeId:"trade-1",
  fillTime:"1799999999000",fillPnl:"-0.25",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long",
  ...overrides
});
const funding = overrides => ({
  instType:"SWAP",instId:"ETH-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",type:"8",subType:"173",
  billId:"223456789012345678",ts:"1799999998000",balChg:"-0.0125",pnl:"-0.0125",
  ...overrides
});
const envelope = data => ({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});

test("normalizes closing fill as fillPnl plus signed fee",()=>{
  const event=normalizeOkxDemoFill(fill());
  assert.equal(event.pnlUsdt,-0.26);
  assert.equal(event.occurredAt,1799999999000);
  assert.equal(event.source,"okx_demo_fills");
  assert.equal(event.sourceRef,"BTC-USDT-SWAP:123456789012345678");
  assert.equal(event.details.accounting,"fillPnl_plus_fee");
});

test("opening fill still records its fee without inventing realized PnL",()=>{
  const event=normalizeOkxDemoFill(fill({subType:"3",fillPnl:"0",fee:"-0.02"}));
  assert.equal(event.pnlUsdt,-0.02);
});

test("positive fee rebate is retained as a positive cash impact",()=>{
  const event=normalizeOkxDemoFill(fill({fillPnl:"0.1",fee:"0.01"}));
  assert.equal(event.pnlUsdt,0.11);
});

test("normalizes funding using signed balance delta once, not pnl plus balance delta",()=>{
  const event=normalizeOkxDemoFundingBill(funding({balChg:"-0.015",pnl:"-0.015"}));
  assert.equal(event.pnlUsdt,-0.015);
  assert.equal(event.details.reportedPnlUsdt,-0.015);
  assert.equal(event.details.accounting,"signed_balChg_only");
});

test("normalizes funding income as positive balance impact",()=>{
  const event=normalizeOkxDemoFundingBill(funding({subType:"174",balChg:"0.02",pnl:"0.02"}));
  assert.equal(event.pnlUsdt,0.02);
});

test("rejects unsupported instruments, currencies, malformed values and sign contradictions",()=>{
  assert.throws(()=>normalizeOkxDemoFill(fill({feeCcy:"BTC"})),/OKX_DEMO_FILL_NOT_NORMALIZABLE/);
  assert.throws(()=>normalizeOkxDemoFill(fill({fillPnl:"NaN"})),/OKX_DEMO_FILL_PNL_INVALID/);
  assert.throws(()=>normalizeOkxDemoFill(fill({fillTime:"123"})),/OKX_DEMO_FILL_TIME_INVALID/);
  assert.throws(()=>normalizeOkxDemoFundingBill(funding({mgnMode:"cross"})),/OKX_DEMO_FUNDING_NOT_NORMALIZABLE/);
  assert.throws(()=>normalizeOkxDemoFundingBill(funding({subType:"173",balChg:"0.01"})),/OKX_DEMO_FUNDING_SIGN_MISMATCH/);
  assert.throws(()=>normalizeOkxDemoFundingBill(funding({ts:"bad"})),/OKX_DEMO_FUNDING_TIME_INVALID/);
});

test("prevalidates pages and appends deterministic idempotent events",()=>{
  const events=new Map();
  const ledger={appendRealizedPnl(event){
    const key=event.source+"|"+event.sourceRef;
    if(events.has(key))return {appended:false,duplicate:true,eventId:event.eventId};
    events.set(key,event);
    return {appended:true,duplicate:false,eventId:event.eventId};
  }};
  const page={fills:envelope([fill()]),fundingBills:envelope([funding()]),ledger};
  assert.deepEqual(ingestOkxDemoPnlPage(page),{
    received:2,appended:2,duplicates:0,source:"OKX_DEMO_PNL_PAGE_INGESTION",mode:"demo",readOnly:true
  });
  assert.deepEqual(ingestOkxDemoPnlPage(page),{
    received:2,appended:0,duplicates:2,source:"OKX_DEMO_PNL_PAGE_INGESTION",mode:"demo",readOnly:true
  });
  assert.equal(events.size,2);
});

test("rejects duplicate source references within one page before any ledger write",()=>{
  let writes=0;
  const ledger={appendRealizedPnl(){writes++;return {appended:true,duplicate:false};}};
  assert.throws(()=>ingestOkxDemoPnlPage({
    fills:envelope([fill(),fill()]),fundingBills:envelope([]),ledger
  }),/OKX_DEMO_PNL_PAGE_DUPLICATE_SOURCE_REF/);
  assert.equal(writes,0);
});

test("rejects untagged, non-Demo or non-read-only data envelopes",()=>{
  const ledger={appendRealizedPnl(){return {appended:true,duplicate:false};}};
  assert.throws(()=>ingestOkxDemoPnlPage({fills:{data:[]},fundingBills:envelope([]),ledger}),
    /OKX_DEMO_FILLS_ENVELOPE_INVALID/);
  assert.throws(()=>ingestOkxDemoPnlPage({
    fills:envelope([]),fundingBills:{...envelope([]),mode:"live"},ledger
  }),/OKX_DEMO_FUNDING_ENVELOPE_INVALID/);
});

test("requires a durable strategy ledger append interface",()=>{
  assert.throws(()=>ingestOkxDemoPnlPage({
    fills:envelope([]),fundingBills:envelope([]),ledger:{}
  }),/STRATEGY_LEDGER_REQUIRED/);
});


test("normalizes a fetched page and delegates ledger rows plus cursor in one atomic commit",()=>{
  let received;
  const ledger={commitRealizedPnlImportPage(value){received=value;return {committed:true};}};
  const result=commitOkxDemoPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",
    page:envelope([fill({billId:"777",fillPnl:"-0.1",fee:"-0.01"})]),
    ledger,cursorBillId:"777",complete:false,committedAt:1800000000000
  });
  assert.deepEqual(result,{committed:true});
  assert.equal(received.streamKey,"okx_demo_fills:BTC-USDT-SWAP");
  assert.equal(received.events.length,1);
  assert.equal(received.events[0].pnlUsdt,-0.11);
  assert.equal(received.cursorBillId,"777");
  assert.equal(received.complete,false);
  assert.equal(received.committedAt,1800000000000);
});

test("atomic page committer rejects wrong stream source and non-atomic ledger interfaces",()=>{
  const ledger={commitRealizedPnlImportPage(){}};
  assert.throws(()=>commitOkxDemoPnlImportPage({
    streamKey:"okx_demo_funding:BTC-USDT-SWAP",page:envelope([fill()]),ledger,
    cursorBillId:"123",complete:true,committedAt:1
  }),/OKX_DEMO_FUNDING_NOT_NORMALIZABLE/);
  assert.throws(()=>commitOkxDemoPnlImportPage({
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",page:envelope([]),ledger:{},
    cursorBillId:null,complete:true,committedAt:1
  }),/ATOMIC_IMPORT_LEDGER_REQUIRED/);
});


test("forwards initial baseline high-water bill ID into the atomic ledger checkpoint",()=>{
 let received;
 const ledger={commitRealizedPnlImportPage(value){received=value;return {committed:true};}};
 commitOkxDemoPnlImportPage({
  streamKey:"okx_demo_fills:BTC-USDT-SWAP",page:envelope([fill({billId:"777"})]),ledger,
  cursorBillId:"777",complete:true,committedAt:1800000000000,baselineHighWaterBillId:"888"
 });
 assert.equal(received.baselineHighWaterBillId,"888");
});
