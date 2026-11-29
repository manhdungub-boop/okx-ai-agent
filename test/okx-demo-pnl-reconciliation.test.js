import test from "node:test";
import assert from "node:assert/strict";
import { reconcileOkxDemoPnl, reconcileOkxDemoPnlFromLedger, reconcileOkxDemoPnlFromPersistentLedger } from "../src/okx-demo-pnl-reconciliation.js";

const start=1700000000000,end=1800000000000;
const historyRow=(overrides={})=>({
  instType:"SWAP",instId:"BTC-USDT-SWAP",mgnMode:"isolated",posId:"position-1",
  uTime:String(end-1000),pnl:"1.5",fee:"-0.1",fundingFee:"-0.05",
  liqPenalty:"-0.02",settledPnl:"",realizedPnl:"1.33",...overrides
});
const envelope=(data=[historyRow()],overrides={})=>({
  source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data,...overrides
});
const ledgerEvents=[
  {eventType:"realized_pnl",eventId:"fill-1",sourceRef:"BTC-USDT-SWAP:fill-1",source:"okx_demo_fills",occurredAt:end-2000,pnlUsdt:1.4,details:{instrumentId:"BTC-USDT-SWAP"}},
  {eventType:"realized_pnl",eventId:"fund-1",sourceRef:"BTC-USDT-SWAP:fund-1",source:"okx_demo_funding",occurredAt:end-1500,pnlUsdt:-0.05,details:{instrumentId:"BTC-USDT-SWAP"}}
];
function run(overrides={}) {
  return reconcileOkxDemoPnl({
    mode:"demo",positionsHistory:envelope(),positionsHistoryComplete:true,
    ledgerEvents,windowStart:start,windowEnd:end,...overrides
  });
}

test("compares fills plus funding to exchange aggregate and exposes unexplained liquidation components",()=>{
  const result=run();
  assert.equal(result.status,"RECONCILIATION_GAP");
  assert.equal(result.riskEngineEligible,false);
  const btc=result.instruments.find(x=>x.instrumentId==="BTC-USDT-SWAP");
  assert.equal(btc.exchangeRealizedPnlUsdt,1.33);
  assert.equal(btc.importedFillUsdt,1.4);
  assert.equal(btc.importedFundingUsdt,-0.05);
  assert.ok(Math.abs(btc.differenceUsdt-0.02)<1e-9);
  assert.equal(btc.exchangeComponents.liquidationPenaltyUsdt,-0.02);
  assert.equal(btc.exchangeComponentConsistency,true);
});

test("returns only a diagnostic match when aggregate components align",()=>{
  const row=historyRow({liqPenalty:"0",realizedPnl:"1.35"});
  const result=run({positionsHistory:envelope([row])});
  assert.equal(result.status,"MATCHED_NOT_PROOF_OF_COMPLETENESS");
  assert.equal(result.instruments[0].matchedWithinTolerance,true);
});

test("reports a gap rather than treating incomplete history as reconciled",()=>{
  const result=run({positionsHistoryComplete:false});
  assert.equal(result.status,"HISTORY_INCOMPLETE");
});

test("detects exchange aggregate arithmetic mismatch",()=>{
  const result=run({positionsHistory:envelope([historyRow({realizedPnl:"9"})])});
  assert.equal(result.status,"EXCHANGE_COMPONENT_MISMATCH");
  assert.equal(result.instruments[0].exchangeComponentConsistency,false);
});

test("aggregates only allowlisted Demo fill/funding ledger events within the explicit window",()=>{
  const events=[
    ...ledgerEvents,
    {eventType:"realized_pnl",source:"manual_adjustment",occurredAt:end-1000,pnlUsdt:500,details:{instrumentId:"BTC-USDT-SWAP"}},
    {eventType:"realized_pnl",eventId:"old-fill",sourceRef:"BTC-USDT-SWAP:old-fill",source:"okx_demo_fills",occurredAt:start-1,pnlUsdt:500,details:{instrumentId:"BTC-USDT-SWAP"}}
  ];
  const result=run({ledgerEvents:events});
  assert.equal(result.instruments[0].importedEventCount,2);
  assert.ok(Math.abs(result.instruments[0].importedFillAndFundingUsdt-1.35)<1e-9);
});

test("isolates instrument totals and accepts an empty position-history result",()=>{
  const result=run({positionsHistory:envelope([
    historyRow({instId:"ETH-USDT-SWAP",posId:"eth-1",pnl:"0.5",fee:"-0.01",fundingFee:"0",liqPenalty:"0",realizedPnl:"0.49"})
  ])});
  assert.equal(result.instruments[0].positionsHistoryRecords,0);
  assert.equal(result.instruments[1].positionsHistoryRecords,1);
});

test("rejects Live, untrusted, missing completeness and malformed windows",()=>{
  assert.throws(()=>run({mode:"live"}),/DEMO_MODE_REQUIRED/);
  assert.throws(()=>run({positionsHistory:envelope([], {mode:"live"})}),/UNTRUSTED_POSITION_HISTORY/);
  assert.throws(()=>run({positionsHistoryComplete:undefined}),/HISTORY_COMPLETENESS_REQUIRED/);
  assert.throws(()=>run({windowStart:end+1}),/INVALID_RECONCILIATION_WINDOW/);
});

test("rejects malformed history rows, duplicate position IDs and nonnumeric components",()=>{
  assert.throws(()=>run({positionsHistory:envelope([historyRow({mgnMode:"cross"})])}),/POSITION_HISTORY_RECORD_INVALID/);
  assert.throws(()=>run({positionsHistory:envelope([historyRow(),historyRow()])}),/POSITION_HISTORY_DUPLICATE_POSITION_ID/);
  assert.throws(()=>run({positionsHistory:envelope([historyRow({fee:"NaN"})])}),/POSITION_HISTORY_AMOUNT_INVALID/);
  assert.throws(()=>run({positionsHistory:envelope([historyRow({uTime:"bad"})])}),/POSITION_HISTORY_RECORD_INVALID/);
});

test("rejects malformed imported events for eligible sources",()=>{
  assert.throws(()=>run({ledgerEvents:[{
    eventType:"realized_pnl",source:"okx_demo_fills",occurredAt:end-1,pnlUsdt:"1",
    details:{instrumentId:"BTC-USDT-SWAP"}
  }]}),/IMPORTED_PNL_EVENT_INVALID/);
});


test("rejects duplicated fill or funding source references before summing",()=>{
 const duplicate={...ledgerEvents[0]};
 assert.throws(()=>run({ledgerEvents:[...ledgerEvents,duplicate]}),
  /IMPORTED_PNL_DUPLICATE_SOURCE_EVENT/);
 const collision={...ledgerEvents[0],eventId:"different-id"};
 assert.throws(()=>run({ledgerEvents:[...ledgerEvents,collision]}),
  /IMPORTED_PNL_DUPLICATE_SOURCE_EVENT/);
});

test("rejects eligible PnL events missing stable event and source references",()=>{
 const malformed={...ledgerEvents[0],eventId:undefined};
 assert.throws(()=>run({ledgerEvents:[malformed]}),/IMPORTED_PNL_EVENT_INVALID/);
});


test("derives PnL reconciliation completeness from both history paginators and four durable import checkpoints",()=>{
 const position=(instId,posId)=>historyRow({instId,posId,liqPenalty:"0",realizedPnl:instId==="BTC-USDT-SWAP"?"1.35":"0"});
 const btc={mode:"demo",source:"OKX_DEMO_POSITION_HISTORY_PAGINATION",readOnly:true,
  instId:"BTC-USDT-SWAP",records:[position("BTC-USDT-SWAP","btc-1")],complete:true};
 const eth={mode:"demo",source:"OKX_DEMO_POSITION_HISTORY_PAGINATION",readOnly:true,
  instId:"ETH-USDT-SWAP",records:[],complete:true};
 const checkpoints=new Map([
  ["okx_demo_fills:BTC-USDT-SWAP",{complete:true}],
  ["okx_demo_fills:ETH-USDT-SWAP",{complete:true}],
  ["okx_demo_funding:BTC-USDT-SWAP",{complete:true}],
  ["okx_demo_funding:ETH-USDT-SWAP",{complete:false}]
 ]);
 const ledger={
  getImportCheckpoint:key=>checkpoints.get(key)??null,
  getEvents:()=>ledgerEvents
 };
 const result=reconcileOkxDemoPnlFromLedger({
  mode:"demo",btcPositionsHistory:btc,ethPositionsHistory:eth,ledger,
  windowStart:start,windowEnd:end
 });
 assert.equal(result.positionsHistoryComplete,true);
 assert.equal(result.pnlImportComplete,false);
 assert.equal(result.status,"PNL_IMPORT_INCOMPLETE");
 assert.equal(result.riskEngineEligible,false);
 assert.equal(result.importCheckpoints.length,4);
});

test("rejects a positions-history paginator result for the wrong instrument",()=>{
 const history={mode:"demo",source:"OKX_DEMO_POSITION_HISTORY_PAGINATION",
  readOnly:true,instId:"ETH-USDT-SWAP",records:[],complete:true};
 const ledger={getImportCheckpoint:()=>({complete:true}),getEvents:()=>[]};
 assert.throws(()=>reconcileOkxDemoPnlFromLedger({
  mode:"demo",btcPositionsHistory:history,ethPositionsHistory:history,ledger,
  windowStart:start,windowEnd:end
 }),/POSITION_HISTORY_PAGINATION_INVALID/);
});

test("reports incomplete position-history pagination even when PnL streams are complete",()=>{
 const btc={mode:"demo",source:"OKX_DEMO_POSITION_HISTORY_PAGINATION",
  readOnly:true,instId:"BTC-USDT-SWAP",records:[],complete:false};
 const eth={...btc,instId:"ETH-USDT-SWAP",complete:true};
 const ledger={getImportCheckpoint:()=>({complete:true}),getEvents:()=>[]};
 const result=reconcileOkxDemoPnlFromLedger({
  mode:"demo",btcPositionsHistory:btc,ethPositionsHistory:eth,ledger,
  windowStart:start,windowEnd:end
 });
 assert.equal(result.status,"HISTORY_INCOMPLETE");
 assert.equal(result.pnlImportComplete,true);
});


test("reconciles persisted positions-history records and derives completeness from SQLite checkpoints",()=>{
 const records={
  "BTC-USDT-SWAP":[historyRow({liqPenalty:"0",realizedPnl:"1.35"})],
  "ETH-USDT-SWAP":[]
 };
 const checkpoints={
  "okx_demo_positions_history:BTC-USDT-SWAP":{complete:true,cursorUTime:String(end-1000),pagesCommitted:1,rowsCommitted:1},
  "okx_demo_positions_history:ETH-USDT-SWAP":{complete:false,cursorUTime:null,pagesCommitted:0,rowsCommitted:0}
 };
 const pnlCheckpoints={
  "okx_demo_fills:BTC-USDT-SWAP":{complete:true},
  "okx_demo_fills:ETH-USDT-SWAP":{complete:true},
  "okx_demo_funding:BTC-USDT-SWAP":{complete:true},
  "okx_demo_funding:ETH-USDT-SWAP":{complete:true}
 };
 const ledger={
  getPositionsHistoryCheckpoint:key=>checkpoints[key]??null,
  getPositionsHistory:instId=>records[instId],
  getImportCheckpoint:key=>pnlCheckpoints[key]??null,
  getEvents:()=>ledgerEvents
 };
 const result=reconcileOkxDemoPnlFromPersistentLedger({
  mode:"demo",ledger,windowStart:start,windowEnd:end
 });
 assert.equal(result.positionsHistoryComplete,false);
 assert.equal(result.status,"HISTORY_INCOMPLETE");
 assert.equal(result.positionsHistoryCheckpoints.length,2);
 assert.equal(result.riskEngineEligible,false);
});

test("persistent reconciliation fails closed when position history ledger methods are absent",()=>{
 assert.throws(()=>reconcileOkxDemoPnlFromPersistentLedger({
  mode:"demo",ledger:{},windowStart:start,windowEnd:end
 }),/POSITIONS_HISTORY_LEDGER_REQUIRED/);
});

test("does not mark completed baseline PnL imports fresh without refresh-cycle checkpoints",()=>{
 const position=(instId,posId)=>historyRow({instId,posId,liqPenalty:"0",realizedPnl:instId==="BTC-USDT-SWAP"?"1.35":"0"});
 const btc={mode:"demo",source:"OKX_DEMO_POSITION_HISTORY_PAGINATION",readOnly:true,
  instId:"BTC-USDT-SWAP",records:[position("BTC-USDT-SWAP","btc-1")],complete:true};
 const eth={mode:"demo",source:"OKX_DEMO_POSITION_HISTORY_PAGINATION",readOnly:true,
  instId:"ETH-USDT-SWAP",records:[],complete:true};
 const ledger={
  getImportCheckpoint:()=>({complete:true}),
  getEvents:()=>ledgerEvents
 };
 const result=reconcileOkxDemoPnlFromLedger({
  mode:"demo",btcPositionsHistory:btc,ethPositionsHistory:eth,ledger,
  windowStart:start,windowEnd:end
 });
 assert.equal(result.pnlImportComplete,true);
 assert.equal(result.pnlImportFreshnessVerified,false);
 assert.equal(result.status,"PNL_IMPORT_FRESHNESS_UNVERIFIED");
});

test("persistent reconciliation requires a completed incremental positions-history refresh",()=>{
 const checkpoints={
  "okx_demo_positions_history:BTC-USDT-SWAP":{complete:true,cursorUTime:String(end-1000),pagesCommitted:1,rowsCommitted:1},
  "okx_demo_positions_history:ETH-USDT-SWAP":{complete:true,cursorUTime:String(end-1000),pagesCommitted:1,rowsCommitted:0}
 };
 const ledger={
  getPositionsHistoryCheckpoint:key=>checkpoints[key]??null,
  getPositionsHistory:()=>[],
  getPositionsHistoryRefreshState:key=>({status:key.includes("BTC")?"COMPLETE":"RUNNING",targetHighWaterUTime:String(end-1000)}),
  getImportCheckpoint:()=>({complete:true}),
  getEvents:()=>[]
 };
 const result=reconcileOkxDemoPnlFromPersistentLedger({
  mode:"demo",ledger,windowStart:start,windowEnd:end
 });
 assert.equal(result.positionsHistoryComplete,false);
 assert.equal(result.status,"HISTORY_INCOMPLETE");
});
