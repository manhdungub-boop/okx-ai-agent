import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {SqliteStrategyLedger} from "../src/sqlite-strategy-ledger.js";
import {OkxDemoExecutionLedger} from "../src/okx-demo-execution-ledger.js";
import {normalizeOkxDemoFill,normalizeOkxDemoFundingBill} from "../src/okx-demo-pnl-normalizer.js";
import {syncOkxDemoPnlHistory,syncOkxDemoPnlHistoryIncremental} from "../src/okx-demo-history-importer.js";
import {syncOkxDemoAccountBillsIncremental} from "../src/okx-demo-account-bills-importer.js";
const SOURCE="OKX_DEMO_PRIVATE_REST";
const tagged=data=>({source:SOURCE,mode:"demo",readOnly:true,data});
const fill=(instId,billId)=>({instType:"SWAP",instId,billId:String(billId),tradeId:"t"+billId,fillTime:"1799999999000",fillPnl:"0.10",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long"});
const funding=(instId,billId,subType="173")=>({instType:"SWAP",instId,billId:String(billId),type:"8",subType,ts:"1799999998000",ccy:"USDT",mgnMode:"isolated",balChg:"-0.02",pnl:"-0.02"});
const accountBill=(billId)=>({ccy:"USDT",billId:String(billId),ts:"1799999997000",type:"2",subType:"1",balChg:"1"});
function fixture(){const dir=mkdtempSync(join(tmpdir(),"okx-incremental-"));const filename=join(dir,"ledger.sqlite");const ledger=new SqliteStrategyLedger({filename});return{dir,filename,ledger,close(){this.ledger.close();rmSync(dir,{recursive:true,force:true});}};}
function seedPnl(ledger,kind,instId,row){
 const event=kind==="fills"?normalizeOkxDemoFill(row):normalizeOkxDemoFundingBill(row);
 ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_"+kind+":"+instId,events:[event],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
}
test("refreshes all four PnL streams until their exact baseline bill ID is reached",async()=>{
 const f=fixture();try{
  for(const instId of ["BTC-USDT-SWAP","ETH-USDT-SWAP"]){seedPnl(f.ledger,"fills",instId,fill(instId,"100"));seedPnl(f.ledger,"funding",instId,funding(instId,"100"));}
  const calls=[];
  const client={
   getFillsHistory:async({instId,after,limit})=>{calls.push(["fills",instId,after]);return tagged([fill(instId,"102"),fill(instId,"101"),fill(instId,"100")]);},
   getFundingBillsHistory:async({instId,after,limit})=>{calls.push(["funding",instId,after]);return tagged([funding(instId,"102","8"),funding(instId,"101","173"),funding(instId,"100","173")]);}
  };
  const result=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:3,maxPagesPerStream:2,clock:()=>10});
  assert.equal(result.complete,true);assert.equal(result.streams.length,4);
  assert.ok(result.streams.every(x=>x.status==="COMPLETE"));
  assert.equal(calls.length,4);
  assert.equal(f.ledger.getIncrementalRefreshStates().filter(x=>x.status==="COMPLETE").length,4);
  const btcFunding=f.ledger.getEvents({eventType:"realized_pnl"}).filter(x=>x.source==="okx_demo_funding"&&x.details.instrumentId==="BTC-USDT-SWAP");
  assert.equal(btcFunding.length,2); // subtype 8 advanced the cursor but was not normalized
 }finally{f.close();}
});
test("resumes an incremental PnL scan across bounded runs and promotes only after target hit",async()=>{
 const f=fixture();try{
  const instId="BTC-USDT-SWAP";seedPnl(f.ledger,"fills",instId,fill(instId,"100"));
  const unused=normalizeOkxDemoFundingBill(funding("ETH-USDT-SWAP","100"));
  f.ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_fills:ETH-USDT-SWAP",events:[normalizeOkxDemoFill(fill("ETH-USDT-SWAP","100"))],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
  for(const id of ["BTC-USDT-SWAP","ETH-USDT-SWAP"])f.ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_funding:"+id,events:[normalizeOkxDemoFundingBill(funding(id,"100"))],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
  let secondPage=false;const client={
   getFillsHistory:async({instId,after})=>tagged(instId=== "BTC-USDT-SWAP"?(after? [fill(instId,"100")]:[fill(instId,"102"),fill(instId,"101")]):[fill(instId,"100")]),
   getFundingBillsHistory:async({instId,after})=>tagged([funding(instId,"100")])
  };
  // Keep one BTC stream RUNNING after the first bounded call, then resume it.
  client.getFillsHistory=async({instId,after})=>{
   if(instId!=="BTC-USDT-SWAP")return tagged([fill(instId,"100")]);
   if(!after)return tagged([fill(instId,"102"),fill(instId,"101")]);
   secondPage=true;return tagged([fill(instId,"100")]);
  };
  const first=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:2,maxPagesPerStream:1,clock:()=>20});
  assert.equal(first.streams.find(x=>x.streamKey==="okx_demo_fills:BTC-USDT-SWAP").status,"RUNNING");
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:BTC-USDT-SWAP").lastSuccessfulHighWaterBillId,"100");
  const second=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:2,maxPagesPerStream:2,clock:()=>30});
  assert.equal(second.streams.find(x=>x.streamKey==="okx_demo_fills:BTC-USDT-SWAP").status,"COMPLETE");
  assert.equal(secondPage,true);
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:BTC-USDT-SWAP").lastSuccessfulHighWaterBillId,"102");
 }finally{f.close();}
});
test("account-bills incremental refresh excludes the baseline target from inserts and resumes",async()=>{
 const f=fixture();try{
  f.ledger.commitAccountBillsImportPage({records:[accountBill("100")],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
  const calls=[];const client={getAccountBillsHistory:async({after})=>{calls.push(after);return tagged(after? [accountBill("100")]:[accountBill("102"),accountBill("101")]);}};
  const first=await syncOkxDemoAccountBillsIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:2,maxPagesPerRun:1,clock:()=>10});
  assert.equal(first.status,"RUNNING");
  const second=await syncOkxDemoAccountBillsIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:2,maxPagesPerRun:2,clock:()=>20});
  assert.equal(second.status,"COMPLETE");
  assert.deepEqual(calls,[undefined,"101"]);
  assert.deepEqual(f.ledger.getAccountBills().map(x=>x.billId).sort(),["100","101","102"]);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,0);
 }finally{f.close();}
});
test("history exhaustion before the baseline target is fail-closed and cannot auto-restart",async()=>{
 const f=fixture();try{
  for(const id of ["BTC-USDT-SWAP","ETH-USDT-SWAP"])f.ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_fills:"+id,events:[normalizeOkxDemoFill(fill(id,"100"))],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
  for(const id of ["BTC-USDT-SWAP","ETH-USDT-SWAP"])f.ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_funding:"+id,events:[normalizeOkxDemoFundingBill(funding(id,"100"))],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
  const client={getFillsHistory:async()=>tagged([]),getFundingBillsHistory:async({instId})=>tagged([funding(instId,"100")])};
  const result=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:10,maxPagesPerStream:1,clock:()=>10});
  assert.equal(result.streams.find(x=>x.streamKey==="okx_demo_fills:BTC-USDT-SWAP").status,"HISTORY_GAP");
  assert.throws(()=>f.ledger.beginIncrementalRefresh("okx_demo_fills:BTC-USDT-SWAP",20),/OPERATOR_RECOVERY/);
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:BTC-USDT-SWAP").lastSuccessfulHighWaterBillId,"100");
 }finally{f.close();}
});

test("funding baseline high-water is independent of subtype-filtered PnL events",()=>{
 const f=fixture();try{
  f.ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_funding:BTC-USDT-SWAP",events:[],
   cursorBillId:"90",complete:true,committedAt:1,baselineHighWaterBillId:"120"});
  assert.equal(f.ledger.getIncrementalBaselineHighWaterBillId("okx_demo_funding:BTC-USDT-SWAP"),"120");
  const state=f.ledger.beginIncrementalRefresh("okx_demo_funding:BTC-USDT-SWAP",2);
  assert.equal(state.targetHighWaterBillId,"120");
 }finally{f.close();}
});
test("incremental cursor and target survive SQLite close and reopen",async()=>{
 const f=fixture();try{
  for(const instId of ["BTC-USDT-SWAP","ETH-USDT-SWAP"]){
   seedPnl(f.ledger,"fills",instId,fill(instId,"100"));
   seedPnl(f.ledger,"funding",instId,funding(instId,"100"));
  }
  f.ledger.beginIncrementalRefresh("okx_demo_fills:BTC-USDT-SWAP",10);
  const rows=[fill("BTC-USDT-SWAP","102"),fill("BTC-USDT-SWAP","101")];
  f.ledger.commitIncrementalPnlRefreshPage({streamKey:"okx_demo_fills:BTC-USDT-SWAP",records:rows,
   events:rows.map(normalizeOkxDemoFill),cursorBillId:"101",status:"RUNNING",committedAt:11});
  f.ledger.close();
  f.ledger=new SqliteStrategyLedger({filename:f.filename});
  const resumed=f.ledger.getIncrementalRefreshState("okx_demo_fills:BTC-USDT-SWAP");
  assert.equal(resumed.targetHighWaterBillId,"100");
  assert.equal(resumed.inProgressAfterBillId,"101");
  const client={
   getFillsHistory:async({instId,after})=>tagged(after?[fill(instId,"100")]:[fill(instId,"100")]),
   getFundingBillsHistory:async({instId})=>tagged([funding(instId,"100")])
  };
  const result=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:client,ledger:f.ledger,limit:10,maxPagesPerStream:2,clock:()=>20});
  assert.equal(result.streams.find(x=>x.streamKey==="okx_demo_fills:BTC-USDT-SWAP").status,"COMPLETE");
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:BTC-USDT-SWAP").lastSuccessfulHighWaterBillId,"102");
 }finally{f.close();}
});
test("a conflicting event aborts the whole page transaction without cursor or audit advance",()=>{
 const f=fixture();try{
  const instId="BTC-USDT-SWAP";seedPnl(f.ledger,"fills",instId,fill(instId,"100"));
  f.ledger.beginIncrementalRefresh("okx_demo_fills:"+instId,10);
  f.ledger.appendRealizedPnl({eventId:"okx_demo_fills:BTC-USDT-SWAP:101",occurredAt:1,pnlUsdt:99,source:"other",sourceRef:"conflict"});
  const rows=[fill(instId,"102"),fill(instId,"101")];
  assert.throws(()=>f.ledger.commitIncrementalPnlRefreshPage({
   streamKey:"okx_demo_fills:"+instId,records:rows,events:rows.map(normalizeOkxDemoFill),
   cursorBillId:"101",status:"RUNNING",committedAt:11
  }),/LEDGER_EVENT_ID_COLLISION/);
  const state=f.ledger.getIncrementalRefreshState("okx_demo_fills:"+instId);
  assert.equal(state.status,"RUNNING");assert.equal(state.inProgressAfterBillId,null);
  assert.equal(state.pagesCommitted,0);assert.equal(f.ledger.getIncrementalRefreshAudit("okx_demo_fills:"+instId).length,0);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).some(x=>x.sourceRef==="BTC-USDT-SWAP:102"),false);
 }finally{f.close();}
});
test("legacy completed baseline without explicit high-water metadata fails closed",()=>{
 const f=fixture();try{
  f.ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_funding:BTC-USDT-SWAP",events:[],
   cursorBillId:"90",complete:true,committedAt:1});
  assert.throws(()=>f.ledger.beginIncrementalRefresh("okx_demo_funding:BTC-USDT-SWAP",2),/HIGH_WATER_MISSING/);
 }finally{f.close();}
});

test("a conflicting account-bill baseline target rolls back the entire page",()=>{
 const f=fixture();try{
  f.ledger.commitAccountBillsImportPage({records:[accountBill("100")],cursorBillId:"100",complete:true,committedAt:1});
  f.ledger.beginIncrementalRefresh("okx_demo_account_bills:USDT",10);
  const rows=[accountBill("102"),accountBill("101"),{...accountBill("100"),balChg:"999"}];
  assert.throws(()=>f.ledger.commitIncrementalAccountBillsPage({
   streamKey:"okx_demo_account_bills:USDT",records:rows,cursorBillId:"100",status:"COMPLETE",committedAt:11
  }),/INCREMENTAL_TARGET_BILL_PAYLOAD_MISMATCH/);
  assert.deepEqual(f.ledger.getAccountBills().map(x=>x.billId),["100"]);
  const state=f.ledger.getIncrementalRefreshState("okx_demo_account_bills:USDT");
  assert.equal(state.status,"RUNNING");assert.equal(state.inProgressAfterBillId,null);
  assert.equal(state.pagesCommitted,0);assert.equal(f.ledger.getIncrementalRefreshAudit("okx_demo_account_bills:USDT").length,0);
 }finally{f.close();}
});


test("account-bills retention gap preserves last successful high-water and cannot auto-restart", async () => {
 const f=fixture();
 try {
  f.ledger.commitAccountBillsImportPage({
   records:[accountBill("100")],cursorBillId:"100",complete:true,committedAt:1,
   baselineHighWaterBillId:"100"
  });
  const client={getAccountBillsHistory:async()=>tagged([accountBill("102")])};
  const result=await syncOkxDemoAccountBillsIncremental({
   mode:"demo",accountClient:client,ledger:f.ledger,limit:2,maxPagesPerRun:2,clock:()=>10
  });
  assert.equal(result.status,"HISTORY_GAP");
  assert.equal(result.complete,false);
  const state=f.ledger.getIncrementalRefreshState("okx_demo_account_bills:USDT");
  assert.equal(state.status,"HISTORY_GAP");
  assert.equal(state.lastSuccessfulHighWaterBillId,"100");
  assert.equal(state.targetHighWaterBillId,"100");
  assert.equal(state.inProgressAfterBillId,"102");
  assert.equal(f.ledger.getIncrementalRefreshAudit("okx_demo_account_bills:USDT").at(-1).status,"HISTORY_GAP");
  assert.deepEqual(f.ledger.getAccountBills().map(x=>x.billId).sort(),["100","102"]);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,0);
  assert.throws(()=>f.ledger.beginIncrementalRefresh("okx_demo_account_bills:USDT",20),/OPERATOR_RECOVERY/);
 } finally { f.close(); }
});

test("awaits asynchronous Durable Object RPCs for PnL refresh state and commits",async()=>{
 const f=fixture();try{
  for(const instId of ["BTC-USDT-SWAP","ETH-USDT-SWAP"]){
   seedPnl(f.ledger,"fills",instId,fill(instId,"100"));
   seedPnl(f.ledger,"funding",instId,funding(instId,"100"));
  }
  const rpcCalls=[];
  const ledger={
   beginIncrementalRefresh:async(...args)=>{rpcCalls.push("begin");return f.ledger.beginIncrementalRefresh(...args);},
   getIncrementalRefreshState:async(...args)=>{rpcCalls.push("read");return f.ledger.getIncrementalRefreshState(...args);},
   commitIncrementalPnlRefreshPage:async(...args)=>{rpcCalls.push("commit");return f.ledger.commitIncrementalPnlRefreshPage(...args);}
  };
  const client={
   getFillsHistory:async({instId})=>tagged([fill(instId,"102"),fill(instId,"101"),fill(instId,"100")]),
   getFundingBillsHistory:async({instId})=>tagged([funding(instId,"102","173"),funding(instId,"101","173"),funding(instId,"100","173")])
  };
  const result=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:client,ledger,limit:3,maxPagesPerStream:2,clock:()=>50});
  assert.equal(result.complete,true);
  assert.equal(result.streams.length,4);
  assert.equal(result.streams.every(x=>x.status==="COMPLETE"),true);
  assert.equal(rpcCalls.filter(x=>x==="begin").length,4);
  assert.equal(rpcCalls.filter(x=>x==="commit").length,4);
  assert.ok(rpcCalls.includes("read"));
 }finally{f.close();}
});

test("empty Demo PnL streams receive an explicit zero high-water sentinel and refresh without false HISTORY_GAP",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"okx-empty-baseline-"));const filename=join(dir,"ledger.sqlite");let ledger=new SqliteStrategyLedger({filename});
 try{
  const emptyClient={getFillsHistory:async()=>tagged([]),getFundingBillsHistory:async()=>tagged([])};
  const initial=await (await import("../src/okx-demo-history-importer.js")).syncOkxDemoPnlHistory({mode:"demo",accountClient:emptyClient,ledger,limit:10,maxPagesPerStream:1,clock:()=>100});
  assert.equal(initial.complete,true);
  for(const key of ["okx_demo_fills:BTC-USDT-SWAP","okx_demo_fills:ETH-USDT-SWAP","okx_demo_funding:BTC-USDT-SWAP","okx_demo_funding:ETH-USDT-SWAP"]){
   assert.equal(ledger.getImportCheckpoint(key).baselineHighWaterBillId,"0");
  }
  const noFetch={getFillsHistory:async()=>{throw new Error("EMPTY_STREAM_MUST_NOT_FETCH");},getFundingBillsHistory:async()=>{throw new Error("EMPTY_STREAM_MUST_NOT_FETCH");}};
  const refreshed=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:noFetch,ledger,limit:10,maxPagesPerStream:1,clock:()=>200});
  assert.equal(refreshed.complete,true);
  assert.equal(refreshed.streams.length,4);
  assert.ok(refreshed.streams.every(x=>x.status==="COMPLETE"&&x.pagesThisRun===1));
  assert.ok(ledger.getIncrementalRefreshStates().every(x=>x.status==="COMPLETE"&&x.lastSuccessfulHighWaterBillId==="0"));
 }finally{ledger.close();rmSync(dir,{recursive:true,force:true});}
});


test("Durable Object empty PnL streams persist a zero baseline and complete incremental refresh",async()=>{
 const db=new DatabaseSync(":memory:");
 const storage={
  sql:{exec(query,...bindings){
   const statement=db.prepare(query);
   if(/^\\s*(SELECT|PRAGMA|WITH)\\b/i.test(query))return{toArray:()=>statement.all(...bindings)};
   statement.run(...bindings);return{toArray:()=>[]};
  }},
  transactionSync(callback){
   db.exec("BEGIN IMMEDIATE");
   try{const result=callback();db.exec("COMMIT");return result;}
   catch(error){db.exec("ROLLBACK");throw error;}
  }
 };
 const ledger=new OkxDemoExecutionLedger({storage},{scopeId:"demo-empty-pnl-do-test",cryptoProvider:globalThis.crypto,
  clock:()=>1800000000000,approvalAuthority:Object.freeze({trustedReviewerBoundary:true})});
 try{
  const emptyClient={getFillsHistory:async()=>tagged([]),getFundingBillsHistory:async()=>tagged([])};
  const initial=await syncOkxDemoPnlHistory({mode:"demo",accountClient:emptyClient,ledger,limit:10,maxPagesPerStream:1,clock:()=>1800000000000});
  assert.equal(initial.complete,true);
  const keys=["okx_demo_fills:BTC-USDT-SWAP","okx_demo_fills:ETH-USDT-SWAP",
   "okx_demo_funding:BTC-USDT-SWAP","okx_demo_funding:ETH-USDT-SWAP"];
  for(const key of keys)assert.equal(ledger.getImportCheckpoint(key).baselineHighWaterBillId,"0");
  const noFetch={getFillsHistory:async()=>{throw new Error("EMPTY_STREAM_MUST_NOT_FETCH");},
   getFundingBillsHistory:async()=>{throw new Error("EMPTY_STREAM_MUST_NOT_FETCH");}};
  const refreshed=await syncOkxDemoPnlHistoryIncremental({mode:"demo",accountClient:noFetch,ledger,limit:10,maxPagesPerStream:1,clock:()=>1800000000100});
  assert.equal(refreshed.complete,true);
  assert.equal(refreshed.streams.length,4);
  assert.ok(refreshed.streams.every(x=>x.status==="COMPLETE"&&x.pagesThisRun===1));
  assert.ok(keys.every(key=>ledger.getIncrementalRefreshState(key).status==="COMPLETE"&&
   ledger.getIncrementalRefreshState(key).lastSuccessfulHighWaterBillId==="0"));
 }finally{db.close();}
});
