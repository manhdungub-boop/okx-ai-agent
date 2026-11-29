import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoAccountBillsPages } from "../src/okx-demo-account-bills-paginator.js";

const row=(billId,overrides={})=>({
  ccy:"USDT",billId:String(billId),ts:"1799999999000",type:"1",subType:"11",
  balChg:"1",...overrides
});
const tagged=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});

test("paginates all USDT bill types by descending billId and preserves transfers",async()=>{
  const calls=[];
  const pages=[
    [row("900"),row("899",{type:"2",subType:"1",balChg:"-0.1",instType:"SPOT"})],
    [row("898",{type:"8",subType:"173",balChg:"-0.02",instType:"SWAP"})]
  ];
  const accountClient={getAccountBillsHistory:async args=>{
    calls.push(args);
    return tagged(pages.shift()??[]);
  }};
  const result=await collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient,limit:2,maxPages:5
  });
  assert.equal(result.complete,true);
  assert.equal(result.records.length,3);
  assert.equal(result.records[0].type,"1");
  assert.equal(result.records[0].subType,"11");
  assert.equal(result.records[1].instType,"SPOT");
  assert.deepEqual(calls.map(x=>x.after),[undefined,"899"]);
});

test("returns a resumable cursor when the page budget is exhausted",async()=>{
  const calls=[];
  const accountClient={getAccountBillsHistory:async args=>{
    calls.push(args);
    const n=calls.length;
    return tagged([row(1000-n*2),row(999-n*2)]);
  }};
  const result=await collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient,limit:2,maxPages:1
  });
  assert.equal(result.complete,false);
  assert.equal(result.nextAfter,"999");
  assert.equal(result.pagesFetched,1);
});

test("accepts empty history and validates optional time window",async()=>{
  const result=await collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([])},
    begin:"1799999990000",end:"1799999999999"
  });
  assert.equal(result.complete,true);
  assert.deepEqual(result.records,[]);
});

test("rejects Live, invalid dependencies, cursors, page envelopes and malformed records",async()=>{
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"live",accountClient:{getAccountBillsHistory:async()=>tagged([])}
  }),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({mode:"demo"}),/ACCOUNT_BILLS_CLIENT_REQUIRED/);
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([])},after:"x"
  }),/INVALID_HISTORY_CURSOR/);
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>({data:[]})}
  }),/ACCOUNT_BILLS_ENVELOPE_INVALID/);
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([row("100",{balChg:"NaN"})])}
  }),/ACCOUNT_BILL_RECORD_INVALID/);
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([row("100"),row("101")])},
    limit:2
  }),/ACCOUNT_BILLS_NOT_NEWEST_FIRST/);
});

test("rejects duplicate and non-advancing bill cursors",async()=>{
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"demo",accountClient:{getAccountBillsHistory:async()=>tagged([row("100"),row("100")])},
    limit:2
  }),/ACCOUNT_BILLS_NOT_NEWEST_FIRST/);
  let call=0;
  await assert.rejects(()=>collectOkxDemoAccountBillsPages({
    mode:"demo",limit:2,maxPages:2,
    accountClient:{getAccountBillsHistory:async()=>tagged(
      ++call===1?[row("100"),row("99")]:[row("99"),row("98")]
    )}
  }),/ACCOUNT_BILLS_CURSOR_DID_NOT_ADVANCE/);
});
