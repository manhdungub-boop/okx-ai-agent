import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OkxDemoExecutionLedger } from "../src/okx-demo-execution-ledger.js";
import { syncOkxDemoPnlHistory } from "../src/okx-demo-history-importer.js";

function makeLedger(){
 const db=new DatabaseSync(":memory:");
 const storage={
  sql:{exec(query,...bindings){
   const statement=db.prepare(query);
   if(/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return {toArray:()=>statement.all(...bindings)};
   statement.run(...bindings);return {toArray:()=>[]};
  }},
  transactionSync(callback){
   db.exec("BEGIN IMMEDIATE");
   try{const result=callback();db.exec("COMMIT");return result;}
   catch(error){db.exec("ROLLBACK");throw error;}
  }
 };
 const ledger=new OkxDemoExecutionLedger({storage},{scopeId:"demo-risk-test",approvalAuthority:{capability:"test"}});
 return {ledger,db};
}

function seedCompletedIncrementalRefreshes(db,now){
 for(const streamKey of streams){
  db.prepare("INSERT INTO okx_demo_incremental_refresh_state(scope_id,stream_key,last_successful_high_water_bill_id,target_high_water_bill_id,in_progress_after_bill_id,cycle_max_bill_id,status,cycle_started_at,updated_at,pages_committed,rows_committed) VALUES(?,?,?,?,NULL,?,'COMPLETE',?,?,1,1)")
   .run("demo-risk-test",streamKey,"100","100","100",now,now);
 }
}

function appendEquity(ledger,{eventId,occurredAt,equityUsdt,sourceRef}){
 return ledger.appendEquitySnapshot({eventId,occurredAt,equityUsdt,sourceRef,details:{
  currency:"USDT",accountSnapshotTimestamp:occurredAt-1,observedAt:occurredAt,
  accountingField:"balData.USDT.eq",totalEqIgnored:true
 }});
}
const NOW=Date.UTC(2026,5,15,12,0,0);
const streams=[
 "okx_demo_fills:BTC-USDT-SWAP",
 "okx_demo_fills:ETH-USDT-SWAP",
 "okx_demo_funding:BTC-USDT-SWAP",
 "okx_demo_funding:ETH-USDT-SWAP"
];

test("strategy risk metrics fail closed until all four initial PnL import streams are complete",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW;
  ledger.recordInitialEquityBaseline({baselineId:"baseline-1",occurredAt:now-1000,equityUsdt:100,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"equity-1",occurredAt:now,equityUsdt:100,sourceRef:"account:1"});
  assert.throws(()=>ledger.getRiskMetrics({now}),/STRATEGY_PNL_IMPORT_INCOMPLETE/);
  for(const streamKey of streams.slice(0,3)){
   ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:now});
  }
  assert.throws(()=>ledger.getRiskMetrics({now}),/STRATEGY_PNL_IMPORT_INCOMPLETE/);
 }finally{db.close();}
});

test("append-only Demo strategy ledger computes VN daily/weekly realized loss and equity drawdown",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW,day=86400000;
  ledger.recordInitialEquityBaseline({baselineId:"baseline-main",occurredAt:now-3*day,equityUsdt:100,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"equity-opening",occurredAt:now-2*day,equityUsdt:100,sourceRef:"account:opening"});
  appendEquity(ledger,{eventId:"equity-peak",occurredAt:now-day,equityUsdt:120,sourceRef:"account:peak"});
  appendEquity(ledger,{eventId:"equity-current",occurredAt:now,equityUsdt:110,sourceRef:"account:current"});
  const fillEvents=[{
   eventId:"fill-loss",occurredAt:now-1000,pnlUsdt:-5,source:"okx_demo_fills",
   sourceRef:"BTC-USDT-SWAP:100",details:{instrumentId:"BTC-USDT-SWAP",accounting:"fillPnl_plus_fee"}
  },{
   eventId:"fill-gain",occurredAt:now-900,pnlUsdt:12,source:"okx_demo_fills",
   sourceRef:"BTC-USDT-SWAP:101",details:{instrumentId:"BTC-USDT-SWAP"}
  }];
  const fundingEvents=[{
   eventId:"funding-loss",occurredAt:now-800,pnlUsdt:-3,source:"okx_demo_funding",
   sourceRef:"BTC-USDT-SWAP:102",details:{instrumentId:"BTC-USDT-SWAP"}
  }];
  ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:fillEvents,cursorBillId:"101",complete:true,committedAt:now});
  ledger.commitRealizedPnlImportPage({streamKey:streams[2],events:fundingEvents,cursorBillId:"102",complete:true,committedAt:now});
  for(const streamKey of [streams[1],streams[3]]){
   ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:now});
  }
  seedCompletedIncrementalRefreshes(db,now);
  const metrics=ledger.getRiskMetrics({now});
  assert.equal(metrics.dailyRealizedLossUsdt,8);
  assert.equal(metrics.weeklyRealizedLossUsdt,8);
  assert.equal(metrics.strategyDrawdownUsdt,10);
  assert.equal(metrics.currentDrawdownUsdt,10);
  assert.equal(metrics.currentEquityUsdt,110);
  assert.equal(metrics.initialEquityUsdt,100);
  assert.equal(metrics.equitySnapshotAt,now);
  assert.equal(metrics.accountingTimeZone,"Asia/Ho_Chi_Minh");
  assert.equal(metrics.source,"OKX_DEMO_DURABLE_STRATEGY_LEDGER");
  assert.equal(metrics.readOnly,true);
  assert.throws(()=>db.prepare("UPDATE okx_demo_strategy_risk_events SET pnl_usdt=0").run(),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_strategy_risk_events").run(),/append-only/);
 }finally{db.close();}
});

test("strategy ledger is idempotent for repeated PnL pages and rejects conflicting source references",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW,event={eventId:"fill-one",occurredAt:now-1,pnlUsdt:-2,source:"okx_demo_fills",
   sourceRef:"BTC-USDT-SWAP:900",details:{instrumentId:"BTC-USDT-SWAP"}};
  const first={streamKey:streams[0],events:[event],cursorBillId:"900",complete:false,committedAt:now};
  const second={...first,cursorBillId:"899",complete:false};
  assert.equal(ledger.commitRealizedPnlImportPage(first).appended,1);
  assert.throws(()=>ledger.commitRealizedPnlImportPage({...second,events:[{...event,pnlUsdt:-3}]}),/STRATEGY_IMPORT_EVENT_COLLISION/);
  const repeated=ledger.commitRealizedPnlImportPage({...first,events:[event],cursorBillId:"899",complete:false});
  assert.equal(repeated.appended,0);
  assert.equal(repeated.duplicates,1);
  const terminal=ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:[],cursorBillId:null,complete:true,committedAt:now});
  assert.equal(terminal.cursorBillId,"899");
  assert.equal(ledger.getStrategyImportStreams().find(item=>item.streamKey===streams[0]).cursorBillId,"899");
  assert.throws(()=>ledger.commitRealizedPnlImportPage({...first,events:[],complete:false}),/STRATEGY_IMPORT_STREAM_ALREADY_COMPLETE/);
 }finally{db.close();}
});



test("strategy PnL import rejects future-dated events and preserves cursor on terminal empty page",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW,event={eventId:"future-fill",occurredAt:now+1000,pnlUsdt:-1,source:"okx_demo_fills",
   sourceRef:"BTC-USDT-SWAP:future",details:{instrumentId:"BTC-USDT-SWAP"}};
  assert.throws(()=>ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:[event],cursorBillId:"100",complete:false,committedAt:now}),/STRATEGY_IMPORT_EVENT_INVALID/);
  ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:[],cursorBillId:"100",complete:false,committedAt:now});
  const terminal=ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:[],cursorBillId:null,complete:true,committedAt:now});
  assert.equal(terminal.cursorBillId,"100");
 }finally{db.close();}
});


test("existing bounded Demo history importer writes all four streams into the Durable Object strategy ledger",async()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW;
  const fillRows={
   "BTC-USDT-SWAP":[{instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"9001",tradeId:"trade-btc",feeCcy:"USDT",posSide:"net",subType:"1",fillPnl:"-2",fee:"-0.1",fillTime:String(now-2000)}],
   "ETH-USDT-SWAP":[{instType:"SWAP",instId:"ETH-USDT-SWAP",billId:"8001",tradeId:"trade-eth",feeCcy:"USDT",posSide:"net",subType:"1",fillPnl:"1",fee:"-0.1",fillTime:String(now-1900)}]
  };
  const fundingRows={
   "BTC-USDT-SWAP":[{instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"7001",type:"8",ccy:"USDT",mgnMode:"isolated",subType:"173",balChg:"-0.2",pnl:"-0.2",ts:String(now-1800)}],
   "ETH-USDT-SWAP":[{instType:"SWAP",instId:"ETH-USDT-SWAP",billId:"6001",type:"8",ccy:"USDT",mgnMode:"isolated",subType:"174",balChg:"0.1",pnl:"0.1",ts:String(now-1700)}]
  };
  const envelope=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
  const accountClient={
   async getFillsHistory({instId}){return envelope(fillRows[instId]);},
   async getFundingBillsHistory({instId}){return envelope(fundingRows[instId]);}
  };
  const result=await syncOkxDemoPnlHistory({mode:"demo",accountClient,ledger,clock:()=>now,limit:100,maxPagesPerStream:2});
  assert.equal(result.complete,true);
  assert.equal(result.streams.length,4);
  assert.equal(result.streams.every(item=>item.complete),true);
  assert.equal(result.streams.reduce((sum,item)=>sum+item.rowsCommitted,0),4);
  ledger.recordInitialEquityBaseline({baselineId:"import-baseline",occurredAt:now-3000,equityUsdt:50,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"import-equity",occurredAt:now,equityUsdt:50,sourceRef:"account:current"});
   seedCompletedIncrementalRefreshes(db,now);
  const metrics=ledger.getRiskMetrics({now});
  const imported=ledger.getStrategyImportStreams();
  assert.equal(imported.length,4);
  assert.equal(imported.every(item=>item.pagesCommitted>=1),true);
  assert.equal(imported.reduce((sum,item)=>sum+item.rowsCommitted,0),4);
  assert.equal(metrics.dailyRealizedLossUsdt,2.3);
  assert.equal(metrics.weeklyRealizedLossUsdt,2.3);
 }finally{db.close();}
});

test("drawdown metrics require an explicit immutable private-account equity baseline",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW;
  for(const streamKey of streams) ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:now});
  seedCompletedIncrementalRefreshes(db,now);
  appendEquity(ledger,{eventId:"equity-current",occurredAt:now,equityUsdt:45,sourceRef:"account:current"});
  assert.throws(()=>ledger.getRiskMetrics({now}),/STRATEGY_EQUITY_BASELINE_REQUIRED/);
  ledger.recordInitialEquityBaseline({baselineId:"baseline-50",occurredAt:now-1000,equityUsdt:50,sourceRef:"account:baseline"});
  assert.equal(ledger.getRiskMetrics({now}).strategyDrawdownUsdt,5);
  assert.throws(()=>ledger.recordInitialEquityBaseline({baselineId:"baseline-rewrite",occurredAt:now-1000,equityUsdt:500,sourceRef:"account:other"}),/STRATEGY_EQUITY_BASELINE_ALREADY_SET/);
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_strategy_equity_baseline").run(),/immutable/);
 }finally{db.close();}
});

test("strategy equity snapshots must be fresh and positive",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW;
  assert.throws(()=>ledger.appendEquitySnapshot({eventId:"bad",occurredAt:now,equityUsdt:0,sourceRef:"bad"}),/INVALID_STRATEGY_EQUITY_SNAPSHOT/);
  ledger.recordInitialEquityBaseline({baselineId:"baseline-stale",occurredAt:now-120000,equityUsdt:100,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"equity-old",occurredAt:now-60000,equityUsdt:100,sourceRef:"account:old"});
  for(const streamKey of streams) ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:now});
  seedCompletedIncrementalRefreshes(db,now);
  assert.throws(()=>ledger.getRiskMetrics({now,maxSnapshotAgeMs:1000}),/EQUITY_SNAPSHOT_STALE/);
 }finally{db.close();}
});


test("strategy risk metrics fail closed when completed PnL history is stale",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW,staleAt=now-300001;
  ledger.recordInitialEquityBaseline({baselineId:"baseline-pnl-stale",occurredAt:now-2000,equityUsdt:100,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"equity-pnl-stale",occurredAt:now,equityUsdt:100,sourceRef:"account:current"});
  for(const streamKey of streams) ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:staleAt});
  assert.throws(()=>ledger.getRiskMetrics({now,maxPnlAgeMs:300000}),/STRATEGY_PNL_IMPORT_STALE/);
  assert.throws(()=>ledger.getRiskMetrics({now,maxPnlAgeMs:0}),/INVALID_STRATEGY_RISK_WINDOW/);
 }finally{db.close();}
});


test("runtime risk metrics require a complete fresh incremental PnL cycle for every stream",async()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW;
  ledger.recordInitialEquityBaseline({baselineId:"incremental-baseline",occurredAt:now-2000,equityUsdt:100,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"incremental-equity",occurredAt:now,equityUsdt:100,sourceRef:"account:current"});
  for(const streamKey of streams){
   ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:now,baselineHighWaterBillId:"100"});
  }
  assert.throws(()=>ledger.getRiskMetrics({now}),/STRATEGY_PNL_INCREMENTAL_INCOMPLETE/);
  const envelope=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
  const accountClient={
   async getFillsHistory({instId}){
    return envelope([{instType:"SWAP",instId,billId:"100",tradeId:"trade-"+instId,feeCcy:"USDT",posSide:"net",subType:"1",fillPnl:"-1",fee:"-0.1",fillTime:String(now-1000)}]);
   },
   async getFundingBillsHistory({instId}){
    return envelope([{instType:"SWAP",instId,billId:"100",type:"8",ccy:"USDT",mgnMode:"isolated",subType:"1",balChg:"0",pnl:"0",ts:String(now-900)}]);
   }
  };
  const result=await (await import("../src/okx-demo-history-importer.js")).syncOkxDemoPnlHistoryIncremental({
   mode:"demo",accountClient,ledger,clock:()=>now,limit:100,maxPagesPerStream:2
  });
  assert.equal(result.complete,true);
  assert.equal(result.streams.length,4);
  assert.equal(result.streams.every(item=>item.status==="COMPLETE"),true);
  assert.equal(ledger.getRiskMetrics({now}).dailyRealizedLossUsdt,2.2);
  assert.equal(ledger.getRiskMetrics({now}).weeklyRealizedLossUsdt,2.2);
 }finally{db.close();}
});


test("incremental PnL freshness is anchored to cycle start, not the last page commit",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW,staleAt=now-300001;
  ledger.recordInitialEquityBaseline({baselineId:"cycle-age-baseline",occurredAt:now-2000,equityUsdt:100,sourceRef:"account:baseline"});
  appendEquity(ledger,{eventId:"cycle-age-equity",occurredAt:now,equityUsdt:100,sourceRef:"account:current"});
  for(const streamKey of streams){
   ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:null,complete:true,committedAt:now,baselineHighWaterBillId:"100"});
  }
  seedCompletedIncrementalRefreshes(db,now);
  ledger.beginIncrementalRefresh(streams[0],staleAt);
  const event={eventId:"okx_demo_fills:BTC-USDT-SWAP:100",occurredAt:staleAt+1,pnlUsdt:-1,
   source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:100",details:{instrumentId:"BTC-USDT-SWAP"}};
  ledger.commitIncrementalPnlRefreshPage({streamKey:streams[0],
   records:[{instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"100"}],
   events:[event],cursorBillId:"100",status:"COMPLETE",committedAt:now});
  assert.throws(()=>ledger.getRiskMetrics({now,maxPnlAgeMs:300000}),/STRATEGY_PNL_INCREMENTAL_STALE/);
 }finally{db.close();}
});


test("legacy completed PnL import safely backfills baseline from its oldest scanned cursor",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW,event={eventId:"legacy-fill",occurredAt:now-1,pnlUsdt:-1,source:"okx_demo_fills",
   sourceRef:"BTC-USDT-SWAP:9001",details:{instrumentId:"BTC-USDT-SWAP"}};
  ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:[event],cursorBillId:"9001",complete:true,committedAt:now});
  assert.equal(ledger.getImportCheckpoint(streams[0]).baselineHighWaterBillId,null);
  const result=ledger.backfillImportBaselineHighWater(streams[0],now);
  assert.equal(result.backfilled,true);
  assert.equal(result.baselineHighWaterBillId,"9001");
  assert.equal(ledger.getImportCheckpoint(streams[0]).baselineHighWaterBillId,"9001");
  const audit=ledger.getImportBaselineBackfillAudit(streams[0]);
  assert.deepEqual(audit,[{streamKey:streams[0],previousBaselineHighWaterBillId:null,
   recoveredBaselineHighWaterBillId:"9001",sourceCursorBillId:"9001",committedAt:now}]);
  assert.equal(ledger.backfillImportBaselineHighWater(streams[0],now+1).backfilled,false);
  assert.equal(ledger.getImportBaselineBackfillAudit(streams[0]).length,1);
  assert.throws(()=>db.prepare("UPDATE okx_demo_strategy_import_baseline_backfill_audit SET committed_at=? WHERE scope_id=? AND stream_key=?").run(now+2,"demo-risk-test",streams[0]),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_strategy_import_baseline_backfill_audit WHERE scope_id=? AND stream_key=?").run("demo-risk-test",streams[0]),/append-only/);
 }finally{db.close();}
});

test("an empty completed initial stream gets a zero sentinel and can complete an empty incremental scan",()=>{
 const {ledger,db}=makeLedger();
 try{
  const now=NOW;
  ledger.commitRealizedPnlImportPage({streamKey:streams[0],events:[],cursorBillId:null,complete:true,committedAt:now});
  assert.equal(ledger.getImportCheckpoint(streams[0]).baselineHighWaterBillId,"0");
  const state=ledger.beginIncrementalRefresh(streams[0],now);
  assert.equal(state.targetHighWaterBillId,"0");
  const result=ledger.commitIncrementalPnlRefreshPage({streamKey:streams[0],records:[],events:[],
   cursorBillId:null,status:"COMPLETE",committedAt:now,historyExhausted:true,pageLimit:100});
  assert.equal(result.status,"COMPLETE");
  assert.equal(ledger.getIncrementalRefreshState(streams[0]).lastSuccessfulHighWaterBillId,"0");
 }finally{db.close();}
});
