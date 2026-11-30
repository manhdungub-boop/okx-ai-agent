import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createOkxDemoReadOnlyAccountClient } from "../src/okx-demo-readonly-account-client.js";

const FIXED_TIME = new Date("2026-11-28T21:30:00.000Z");
const API_KEY = "demo-key";
const SECRET = "demo-secret";
const PASSPHRASE = "demo-passphrase";

function response(data, { status = 200, code = "0", contentType = "application/json" } = {}) {
  return new Response(JSON.stringify({ code, msg: "", data }), {
    status, headers: { "content-type": contentType }
  });
}

function makeClient(fetchImpl) {
  return createOkxDemoReadOnlyAccountClient({
    mode: "demo", apiKey: API_KEY, secretKey: SECRET, passphrase: PASSPHRASE,
    fetchImpl, clock: () => FIXED_TIME
  });
}

test("refuses live or unspecified mode before any network request", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return response([]); };
  assert.throws(() => createOkxDemoReadOnlyAccountClient({
    mode: "live", apiKey: API_KEY, secretKey: SECRET, passphrase: PASSPHRASE, fetchImpl
  }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoReadOnlyAccountClient({
    apiKey: API_KEY, secretKey: SECRET, passphrase: PASSPHRASE, fetchImpl
  }), /DEMO_MODE_REQUIRED/);
  assert.equal(calls, 0);
});

test("requires all credentials and valid configuration", () => {
  assert.throws(() => createOkxDemoReadOnlyAccountClient({ mode: "demo" }), /OKX_DEMO_CREDENTIALS_REQUIRED/);
  assert.throws(() => createOkxDemoReadOnlyAccountClient({
    mode: "demo", apiKey: API_KEY, secretKey: SECRET, passphrase: PASSPHRASE, timeoutMs: 50
  }), /INVALID_OKX_DEMO_CLIENT_CONFIGURATION/);
});

test("signs GET requests and forces the Demo header for read-only account endpoints", async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    const parsed = new URL(url), path = parsed.pathname;
    if (path.endsWith("/balance")) return response([{ details: [], totalEq: "50" }]);
    if (path.endsWith("/positions")) return response([{ instId: "BTC-USDT-SWAP", pos: "0" }]);
    if (path.endsWith("/account-position-risk")) return response([{ts:"1799999999000",balData:[],posData:[]}]);
    if (path.endsWith("/config")) return response([{ acctLv: "2", posMode: "long_short_mode" }]);
    if (path.endsWith("/subtypes")) return response([{type:"1",typeDesc:"Transfer",subTypeDetails:[{subType:"11",subTypeDesc:"Transfer in"}]}]);
    if (path.endsWith("/leverage-info")) return response([{ instId: "BTC-USDT-SWAP", mgnMode: "isolated", posSide: "long", lever: "2" }]);
    if (path.endsWith("/positions-history")) return response([{instType:"SWAP",instId:"BTC-USDT-SWAP",posId:"123",uTime:"1799999999000",realizedPnl:"-0.125",type:"2"}]);
    if (path.endsWith("/fills-history")) return response([{instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"123456789012345678",tradeId:"456",fillTime:"1799999999000",fillPnl:"-0.2",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long"}]);
    if (path.endsWith("/bills-archive")) return response([{
      instType:"SWAP",instId:"BTC-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",type:"8",subType:"173",
      billId:"123456789012345679",ts:"1799999999000",balChg:"-0.0125",pnl:"-0.0125"
    }]);
    throw new Error("UNEXPECTED_ENDPOINT");
  });

  const balance = await client.getBalance();
  const positions = await client.getPositions();
  const combined = await client.getAccountPositionRisk();
  const config = await client.getAccountConfig();
  const leverage = await client.getLeverageInfo("BTC-USDT-SWAP");
  const history = await client.getPositionsHistory({instId:"BTC-USDT-SWAP",after:"1700000000000",limit:50});
  const fills = await client.getFillsHistory({instId:"BTC-USDT-SWAP",after:"123456789012345678",begin:"1799999990000",end:"1799999999999",limit:50});
  const funding = await client.getFundingBillsHistory({instId:"BTC-USDT-SWAP",after:"123456789012345678",begin:"1799999990000",end:"1799999999999",limit:50});
  const accountBills = await client.getAccountBillsHistory({after:"123456789012345678",begin:"1799999990000",end:"1799999999999",limit:50});
  const subtypeCatalog = await client.getAccountBillSubtypes();
  assert.equal(balance.readOnly, true);
  assert.equal(positions.mode, "demo");
  assert.equal(combined.data[0].ts, "1799999999000");
  assert.equal(config.source, "OKX_DEMO_PRIVATE_REST");
  assert.equal(leverage.data[0].lever, "2");
  assert.equal(history.data[0].realizedPnl, "-0.125");
  assert.equal(fills.data[0].feeCcy, "USDT");
  assert.equal(funding.data[0].balChg, "-0.0125");
  assert.equal(accountBills.data[0].ccy, "USDT");
  assert.equal(subtypeCatalog.data[0].subTypeDetails[0].subType, "11");
  assert.equal(calls.length, 10);

  for (const { url, options } of calls) {
    const path = new URL(url).pathname + new URL(url).search;
    const timestamp = FIXED_TIME.toISOString();
    const expected = createHmac("sha256", SECRET)
      .update(timestamp + "GET" + path)
      .digest("base64");
    assert.equal(new URL(url).origin, "https://openapi.okx.com");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-simulated-trading"], "1");
    assert.equal(options.headers["OK-ACCESS-KEY"], API_KEY);
    assert.equal(options.headers["OK-ACCESS-PASSPHRASE"], PASSPHRASE);
    assert.equal(options.headers["OK-ACCESS-TIMESTAMP"], timestamp);
    assert.equal(options.headers["OK-ACCESS-SIGN"], expected);
    assert.equal("authorization" in options.headers, false);
  }
  assert.match(calls.find(c => new URL(c.url).pathname.endsWith("/positions")).url,
    /instId=BTC-USDT-SWAP%2CETH-USDT-SWAP/);
  assert.match(calls.find(c => new URL(c.url).pathname.endsWith("/account-position-risk")).url,
    /instType=SWAP/);
  const historyCall = calls.find(c => new URL(c.url).pathname.endsWith("/positions-history"));
  assert.match(historyCall.url, /instId=BTC-USDT-SWAP/);
  assert.match(historyCall.url, /after=1700000000000/);
  assert.match(historyCall.url, /limit=50/);
  const fillsCall = calls.find(c => new URL(c.url).pathname.endsWith("/fills-history"));
  assert.match(fillsCall.url, /instType=SWAP/);
  assert.match(fillsCall.url, /instId=BTC-USDT-SWAP/);
  assert.match(fillsCall.url, /after=123456789012345678/);
  assert.match(fillsCall.url, /begin=1799999990000/);
  assert.match(fillsCall.url, /end=1799999999999/);
  const fundingCall = calls.find(c => new URL(c.url).pathname.endsWith("/bills-archive") && new URL(c.url).searchParams.has("type"));
  for (const parameter of ["instType=SWAP","instId=BTC-USDT-SWAP","ccy=USDT","mgnMode=isolated","ctType=linear","type=8","after=123456789012345678","limit=50"]) {
    assert.ok(fundingCall.url.includes(parameter), parameter);
  }
  const allBillsCall = calls.find(c => new URL(c.url).pathname.endsWith("/bills-archive") && !new URL(c.url).searchParams.has("type"));
  assert.ok(allBillsCall.url.includes("ccy=USDT"));
  assert.ok(allBillsCall.url.includes("after=123456789012345678"));
  assert.equal(new URL(allBillsCall.url).searchParams.has("instType"), false);
  assert.equal(new URL(allBillsCall.url).searchParams.has("type"), false);
  assert.equal(new URL(allBillsCall.url).searchParams.has("subType"), false);
});

test("rejects malformed atomic account-position snapshot", async () => {
  const client = makeClient(async () => response([{ts:"bad",balData:[],posData:[]}]));
  await assert.rejects(() => client.getAccountPositionRisk(), /OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID/);
});

test("rejects unexpected instruments in the positions response", async () => {
  const client = makeClient(async () => response([{ instId: "DOGE-USDT-SWAP", pos: "1" }]));
  await assert.rejects(() => client.getPositions(), /OKX_DEMO_POSITIONS_INVALID/);
});

test("fails closed on HTTP, content-type, and exchange API errors", async () => {
  await assert.rejects(() => makeClient(async () => response([], { status: 401 })).getBalance(),
    /OKX_DEMO_HTTP_ERROR/);
  await assert.rejects(() => makeClient(async () => response([], { contentType: "text/html" })).getBalance(),
    /OKX_DEMO_CONTENT_TYPE_INVALID/);
  await assert.rejects(() => makeClient(async () => response([], { code: "50000" })).getBalance(),
    /OKX_DEMO_API_ERROR/);
});

test("validates position-history filters and rejects untrusted history rows", async () => {
  const client = makeClient(async () => response([{
    instType:"SWAP",instId:"BTC-USDT-SWAP",posId:"123",uTime:"1799999999000",realizedPnl:"-0.1",type:"2"
  }]));
  await assert.rejects(() => client.getPositionsHistory({instId:"DOGE-USDT-SWAP"}), /INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(() => client.getPositionsHistory({instId:"BTC-USDT-SWAP",limit:101}), /INVALID_HISTORY_LIMIT/);
  await assert.rejects(() => client.getPositionsHistory({instId:"BTC-USDT-SWAP",after:"not-a-timestamp"}), /INVALID_HISTORY_CURSOR/);
  const invalid = makeClient(async () => response([{
    instType:"SWAP",instId:"BTC-USDT-SWAP",posId:"123",uTime:"x",realizedPnl:"NaN",type:"2"
  }]));
  await assert.rejects(() => invalid.getPositionsHistory({instId:"BTC-USDT-SWAP"}), /OKX_DEMO_POSITION_HISTORY_INVALID/);
});

test("validates fill-history filters and rejects non-USDT or malformed fill rows", async () => {
  const client = makeClient(async () => response([{
    instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"123",tradeId:"456",fillTime:"1799999999000",
    fillPnl:"-0.2",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long"
  }]));
  await assert.rejects(() => client.getFillsHistory({instId:"DOGE-USDT-SWAP"}), /INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(() => client.getFillsHistory({instId:"BTC-USDT-SWAP",after:"not-id"}), /INVALID_HISTORY_CURSOR/);
  await assert.rejects(() => client.getFillsHistory({instId:"BTC-USDT-SWAP",begin:"123"}), /INVALID_HISTORY_TIME/);
  const invalid = makeClient(async () => response([{
    instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"123",tradeId:"456",fillTime:"1799999999000",
    fillPnl:"-0.2",fee:"-0.01",feeCcy:"BTC",subType:"5",posSide:"long"
  }]));
  await assert.rejects(() => invalid.getFillsHistory({instId:"BTC-USDT-SWAP"}), /OKX_DEMO_FILL_HISTORY_INVALID/);
});

test("funding bills are limited to isolated USDT SWAP expenses and income", async () => {
  const row = {instType:"SWAP",instId:"BTC-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",type:"8",subType:"174",
    billId:"123",ts:"1799999999000",balChg:"0.02",pnl:"0.02"};
  const client = makeClient(async () => response([row]));
  assert.equal((await client.getFundingBillsHistory({instId:"BTC-USDT-SWAP"})).data[0].subType, "174");
  const filtered = makeClient(async () => response([{...row,subType:"999"}]));
  const rawCursorPage = await filtered.getFundingBillsHistory({instId:"BTC-USDT-SWAP"});
  assert.equal(rawCursorPage.data.length, 1);
  assert.equal(rawCursorPage.data[0].subType, "999");
  // Non-target type-8 bills remain visible only to advance the raw billId cursor.
  await assert.rejects(() => client.getFundingBillsHistory({instId:"DOGE-USDT-SWAP"}), /INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(() => client.getFundingBillsHistory({instId:"BTC-USDT-SWAP",after:"bad"}), /INVALID_HISTORY_CURSOR/);
  await assert.rejects(() => makeClient(async () => response([{...row,ccy:"BTC"}]))
    .getFundingBillsHistory({instId:"BTC-USDT-SWAP"}), /OKX_DEMO_FUNDING_BILL_INVALID/);
  await assert.rejects(() => makeClient(async () => response([{...row,subType:"173",balChg:"0.02"}]))
    .getFundingBillsHistory({instId:"BTC-USDT-SWAP"}), /OKX_DEMO_FUNDING_SIGN_MISMATCH/);
  await assert.rejects(() => makeClient(async () => response([{...row,mgnMode:"cross"}]))
    .getFundingBillsHistory({instId:"BTC-USDT-SWAP"}), /OKX_DEMO_FUNDING_BILL_INVALID/);
});

test("does not expose any order, cancel, or withdrawal method", () => {
  const client = makeClient(async () => response([]));
  assert.deepEqual(Object.keys(client).sort(), [
    "getAccountBillSubtypes", "getAccountBillsHistory", "getAccountBillsHistoryArchive", "getAccountConfig", "getAccountPositionRisk", "getBalance",
    "getFillsHistory", "getFundingBillsHistory", "getLeverageInfo",
    "getPositions", "getPositionsHistory", "requestAccountBillsHistoryArchive"
  ]);
});


test("all-USDT account bills preserve transfer and non-SWAP account-level rows", async () => {
  const rows = [
    {ccy:"USDT",billId:"900",ts:"1799999999000",type:"1",subType:"11",balChg:"10",from:"6",to:"18"},
    {ccy:"USDT",billId:"899",ts:"1799999998000",type:"2",subType:"1",balChg:"-0.1",instType:"SPOT"},
    {ccy:"USDT",billId:"898",ts:"1799999997000",type:"8",subType:"173",balChg:"-0.02",instType:"SWAP"}
  ];
  const client = makeClient(async (url) => {
    assert.equal(new URL(url).searchParams.get("ccy"),"USDT");
    assert.equal(new URL(url).searchParams.has("instType"),false);
    assert.equal(new URL(url).searchParams.has("type"),false);
    return response(rows);
  });
  const result = await client.getAccountBillsHistory({limit:100});
  assert.equal(result.data.length,3);
  assert.equal(result.data[0].type,"1");
  assert.equal(result.data[0].subType,"11");
  assert.equal(result.data[0].from,"6");
  assert.equal(result.data[1].instType,"SPOT");
});

test("all-USDT account bills validate cursors and reject malformed balance rows", async () => {
  const valid={ccy:"USDT",billId:"900",ts:"1799999999000",type:"1",subType:"11",balChg:"10"};
  const client=makeClient(async()=>response([valid]));
  await assert.rejects(()=>client.getAccountBillsHistory({after:"bad"}),/INVALID_HISTORY_CURSOR/);
  await assert.rejects(()=>client.getAccountBillsHistory({begin:"123"}),/INVALID_HISTORY_TIME/);
  await assert.rejects(()=>client.getAccountBillsHistory({limit:101}),/INVALID_HISTORY_LIMIT/);
  await assert.rejects(()=>makeClient(async()=>response([{...valid,ccy:"BTC"}])).getAccountBillsHistory(),/OKX_DEMO_ACCOUNT_BILL_INVALID/);
  await assert.rejects(()=>makeClient(async()=>response([{...valid,balChg:"NaN"}])).getAccountBillsHistory(),/OKX_DEMO_ACCOUNT_BILL_INVALID/);
});


test("bill subtype catalog is fetched read-only and validates type filters and mappings",async()=>{
 const calls=[];
 const client=makeClient(async(url,options)=>{
  calls.push({url,options});
  return response([{type:"8",typeDesc:"Funding fee",subTypeDetails:[
   {subType:"173",subTypeDesc:"Funding fee expense"}]}]);
 });
 await assert.rejects(()=>client.getAccountBillSubtypes({type:"8,x"}),/INVALID_BILL_TYPE_FILTER/);
 const result=await client.getAccountBillSubtypes({type:"8,1"});
 assert.equal(result.data[0].type,"8");
 assert.equal(new URL(calls[0].url).searchParams.get("type"),"8,1");
 assert.equal(calls[0].options.method,"GET");
 assert.equal(calls[0].options.headers["x-simulated-trading"],"1");
 const invalid=makeClient(async()=>response([{type:"8",typeDesc:"Funding",subTypeDetails:[
  {subType:"173",subTypeDesc:"Expense"},{subType:"173",subTypeDesc:"Duplicate"}]}]));
 await assert.rejects(()=>invalid.getAccountBillSubtypes(),/OKX_DEMO_BILL_SUBTYPES_INVALID/);
});

test("signs Demo historical bills archive POST and GET requests with exact method and path", async () => {
  const calls=[];
  const client=makeClient(async (url,options)=>{
    calls.push({url,options});
    if(options.method==="POST") return response([{result:"false",ts:"1799999999000"}]);
    return response([{state:"finished",fileHref:"https://archive.example/file.csv",ts:"1799999999000"}]);
  });
  const requested=await client.requestAccountBillsHistoryArchive({year:2024,quarter:"Q3",type:"1,2"});
  const ready=await client.getAccountBillsHistoryArchive({year:2024,quarter:"Q3",type:"1,2"});
  assert.equal(requested.data[0].result,"false");
  assert.equal(ready.data[0].state,"finished");
  assert.equal(calls.length,2);
  const post=calls[0], postPath=new URL(post.url).pathname;
  assert.equal(post.options.method,"POST");
  assert.equal(post.options.headers["x-simulated-trading"],"1");
  assert.equal(post.options.body,'{"year":"2024","quarter":"Q3","type":"1,2"}');
  assert.equal(post.options.headers["content-type"],"application/json");
  assert.equal(post.options.headers["OK-ACCESS-SIGN"],createHmac("sha256",SECRET).update(FIXED_TIME.toISOString()+"POST"+postPath+post.options.body).digest("base64"));
  const get=calls[1], getPath=new URL(get.url).pathname+new URL(get.url).search;
  assert.equal(get.options.method,"GET");
  assert.equal(get.options.headers["x-simulated-trading"],"1");
  assert.equal(get.options.headers["OK-ACCESS-SIGN"],createHmac("sha256",SECRET).update(FIXED_TIME.toISOString()+"GET"+getPath).digest("base64"));
});

test("rejects invalid archive request filters and malformed archive status responses", async()=>{
  const client=makeClient(async()=>response([{result:"false",ts:"1799999999000"}]));
  await assert.rejects(()=>client.requestAccountBillsHistoryArchive({year:2020,quarter:"Q1"}),/INVALID_ARCHIVE_QUARTER/);
  await assert.rejects(()=>client.requestAccountBillsHistoryArchive({year:2026,quarter:"Q4"}),/CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE/);
  await assert.rejects(()=>client.requestAccountBillsHistoryArchive({year:2024,quarter:"Q3",type:"all"}),/INVALID_BILL_TYPE_FILTER/);
  const invalid=makeClient(async()=>response([{state:"finished"}]));
  await assert.rejects(()=>invalid.getAccountBillsHistoryArchive({year:2024,quarter:"Q3"}),/OKX_DEMO_ARCHIVE_LINK_MISSING/);
});
