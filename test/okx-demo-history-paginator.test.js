import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoHistoryPages } from "../src/okx-demo-history-paginator.js";

const row = (billId, instId="BTC-USDT-SWAP") => ({instId,billId});

test("paginates newest-first pages using the oldest billId as the next after cursor", async()=>{
  const calls=[];
  const pages=[
    [row("100"),row("99")],
    [row("98"),row("97")],
    [row("96")]
  ];
  const result=await collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",limit:2,maxPages:5,
    fetchPage:async args=>{calls.push(args);return pages.shift();}
  });
  assert.deepEqual(calls,[
    {instId:"BTC-USDT-SWAP",after:undefined,limit:2},
    {instId:"BTC-USDT-SWAP",after:"99",limit:2},
    {instId:"BTC-USDT-SWAP",after:"97",limit:2}
  ]);
  assert.deepEqual(result.records.map(x=>x.billId),["100","99","98","97","96"]);
  assert.equal(result.complete,true);
  assert.equal(result.nextAfter,null);
  assert.equal(result.oldestBillId,"96");
  assert.equal(result.newestBillId,"100");
});

test("returns resumable cursor and never claims complete when page cap is reached",async()=>{
  let page=0;
  const result=await collectOkxDemoHistoryPages({
    instId:"ETH-USDT-SWAP",limit:2,maxPages:2,
    fetchPage:async()=>{page++;return page===1?[row("50","ETH-USDT-SWAP"),row("49","ETH-USDT-SWAP")]:[row("48","ETH-USDT-SWAP"),row("47","ETH-USDT-SWAP")];}
  });
  assert.equal(result.complete,false);
  assert.equal(result.nextAfter,"47");
  assert.equal(result.pagesFetched,2);
});

test("supports resuming from an externally persisted after cursor",async()=>{
  let args;
  const result=await collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",after:"500",limit:10,
    fetchPage:async value=>{args=value;return [row("499")];}
  });
  assert.equal(args.after,"500");
  assert.equal(result.complete,true);
});

test("empty page is complete",async()=>{
  const result=await collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",fetchPage:async()=>[]
  });
  assert.equal(result.complete,true);
  assert.deepEqual(result.records,[]);
});

test("rejects duplicate IDs, unordered pages and non-advancing cursors",async()=>{
  await assert.rejects(()=>collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",limit:2,
    fetchPage:async()=>[row("10"),row("10")]
  }),/HISTORY_PAGE_NOT_NEWEST_FIRST/);
  let call=0;
  await assert.rejects(()=>collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",limit:2,
    fetchPage:async()=>++call===1?[row("10"),row("9")]:[row("9"),row("8")]
  }),/HISTORY_PAGINATION_DUPLICATE_BILL/);
  call=0;
  await assert.rejects(()=>collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",limit:2,
    fetchPage:async()=>++call===1?[row("10"),row("9")]:[row("11"),row("8")]
  }),/HISTORY_CURSOR_DID_NOT_ADVANCE/);
});

test("fails closed on invalid parameters and records",async()=>{
  await assert.rejects(()=>collectOkxDemoHistoryPages({instId:"DOGE-USDT-SWAP",fetchPage:async()=>[]}),/INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(()=>collectOkxDemoHistoryPages({instId:"BTC-USDT-SWAP",limit:101,fetchPage:async()=>[]}),/INVALID_HISTORY_LIMIT/);
  await assert.rejects(()=>collectOkxDemoHistoryPages({instId:"BTC-USDT-SWAP",maxPages:101,fetchPage:async()=>[]}),/INVALID_HISTORY_MAX_PAGES/);
  await assert.rejects(()=>collectOkxDemoHistoryPages({instId:"BTC-USDT-SWAP",after:"bad",fetchPage:async()=>[]}),/INVALID_HISTORY_CURSOR/);
  await assert.rejects(()=>collectOkxDemoHistoryPages({
    instId:"BTC-USDT-SWAP",fetchPage:async()=>[{instId:"BTC-USDT-SWAP",billId:"x"}]
  }),/INVALID_HISTORY_PAGE_RECORD/);
});
