import test from "node:test";
import assert from "node:assert/strict";
import { reconcileOkxDemoCashBalance, reconcileOkxDemoCashBalanceFromLedger } from "../src/okx-demo-cash-balance-reconciliation.js";

const openingTime=1799999990000, closingTime=1799999999000;
const snapshot=(cashBal,uTime)=>({
  source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,
  data:[{details:[{ccy:"USDT",cashBal:String(cashBal),uTime:String(uTime),eq:"999999"}]}]
});
const bill=(billId,ts,type,subType,balChg,extra={})=>({
  ccy:"USDT",billId:String(billId),ts:String(ts),type:String(type),
  subType:String(subType),balChg:String(balChg),...extra
});
const bills=(records)=>({
  mode:"demo",source:"OKX_DEMO_ACCOUNT_BILLS_PAGINATION",
  readOnly:true,currency:"USDT",records
});
const records=[
  bill("900",openingTime+1000,1,11,10,{from:"6",to:"18"}),
  bill("899",openingTime+2000,2,1,-0.1,{instType:"SPOT"}),
  bill("898",openingTime+3000,8,173,-0.02,{instType:"SWAP"}),
  bill("897",closingTime+1000,1,11,100)
];
function run(overrides={}) {
  return reconcileOkxDemoCashBalance({
    mode:"demo",openingSnapshot:snapshot(50,openingTime),
    closingSnapshot:snapshot(59.88,closingTime),
    accountBills:bills(records),accountBillsComplete:true,...overrides
  });
}

test("reconciles USDT cashBal against every USDT bill type without calling transfers PnL",()=>{
  const result=run();
  assert.equal(result.status,"ACCOUNT_BILLS_FRESHNESS_UNVERIFIED");
  assert.equal(result.riskEngineEligible,false);
  assert.equal(result.openingCashBalUsdt,50);
  assert.equal(result.closingCashBalUsdt,59.88);
  assert.ok(Math.abs(result.snapshotDeltaUsdt-9.88)<1e-9);
  assert.equal(result.billCount,3);
  assert.ok(Math.abs(result.billsDeltaUsdt-9.88)<1e-9);
  assert.ok(Math.abs(result.differenceUsdt)<1e-9);
  const transfer=result.groups.find(x=>x.type==="1"&&x.subType==="11");
  assert.equal(transfer.transfer,true);
  assert.equal(transfer.balanceChangeUsdt,10);
});

test("does not claim completeness when bills pagination is partial",()=>{
  const result=run({accountBillsComplete:false});
  assert.equal(result.status,"HISTORY_INCOMPLETE");
  assert.equal(result.matchedWithinTolerance,true);
});

test("reports cash balance mismatch and does not auto-create balancing entries",()=>{
  const result=run({closingSnapshot:snapshot(60,closingTime)});
  assert.equal(result.status,"CASH_BALANCE_RECONCILIATION_GAP");
  assert.ok(Math.abs(result.differenceUsdt+0.12)<1e-9);
  assert.equal(result.riskEngineEligible,false);
});

test("filters bills to the exact open-exclusive and close-inclusive snapshot window",()=>{
  const result=run({accountBills:bills([
    bill("901",openingTime,1,11,500),
    ...records
  ])});
  assert.equal(result.billCount,3);
});

test("rejects Live, untrusted snapshots, ambiguous balances and malformed bills",()=>{
  assert.throws(()=>run({mode:"live"}),/DEMO_MODE_REQUIRED/);
  assert.throws(()=>run({accountBills:{...bills(records),mode:"live"}}),/UNTRUSTED_ACCOUNT_BILLS/);
  assert.throws(()=>run({openingSnapshot:{...snapshot(50,openingTime),data:[{details:[]} ]}}),/USDT_CASH_BALANCE_MISSING_OR_AMBIGUOUS/);
  assert.throws(()=>run({closingSnapshot:snapshot(60,openingTime)}),/BALANCE_SNAPSHOT_WINDOW_INVALID/);
  assert.throws(()=>run({accountBills:bills([bill("1",closingTime,1,11,"NaN")])}),/ACCOUNT_BILL_BALANCE_CHANGE_INVALID/);
  assert.throws(()=>run({accountBills:bills([bill("1",closingTime,1,11,1),bill("1",closingTime,1,11,1)])}),/ACCOUNT_BILLS_DUPLICATE_BILL/);
});

test("rejects missing completeness state and invalid tolerance",()=>{
  assert.throws(()=>run({accountBillsComplete:undefined}),/ACCOUNT_BILLS_COMPLETENESS_REQUIRED/);
  assert.throws(()=>run({toleranceUsdt:-1}),/INVALID_RECONCILIATION_TOLERANCE/);
});


test("reconciles directly from durable ledger and derives completeness from checkpoint",()=>{
 const records=[
  bill("900",openingTime+1000,1,11,10),
  bill("899",openingTime+2000,2,1,-0.1),
  bill("898",openingTime+3000,8,173,-0.02)
 ];
 const ledger={
  getAccountBills:()=>records.map(raw=>({raw})),
  getAccountBillsCheckpoint:()=>({
   cursorBillId:"898",complete:false,pagesCommitted:2,rowsCommitted:3,updatedAt:99
  })
 };
 const result=reconcileOkxDemoCashBalanceFromLedger({
  mode:"demo",openingSnapshot:snapshot(50,openingTime),
  closingSnapshot:snapshot(59.88,closingTime),ledger
 });
 assert.equal(result.status,"HISTORY_INCOMPLETE");
 assert.equal(result.matchedWithinTolerance,true);
 assert.equal(result.importCheckpoint.complete,false);
 assert.equal(result.riskEngineEligible,false);
});

test("does not accept caller-provided completeness instead of a durable checkpoint",()=>{
 assert.throws(()=>reconcileOkxDemoCashBalanceFromLedger({
  mode:"demo",openingSnapshot:snapshot(50,openingTime),
  closingSnapshot:snapshot(60,closingTime),
  ledger:{getAccountBills:()=>[],getAccountBillsCheckpoint:()=>null},
  accountBillsComplete:true
 }),/ACCOUNT_BILLS_IMPORT_CHECKPOINT_REQUIRED/);
});


test("durable cash reconciliation requires an incremental refresh before reporting a fresh match",()=>{
 const rows=[bill("900",openingTime+1000,1,11,10),bill("899",openingTime+2000,2,1,-0.1),bill("898",openingTime+3000,8,173,-0.02)];
 const ledger={
  getAccountBills:()=>rows.map(raw=>({raw})),
  getAccountBillsCheckpoint:()=>({cursorBillId:"898",complete:true,pagesCommitted:2,rowsCommitted:3,updatedAt:99}),
  getIncrementalRefreshState:()=>null
 };
 const result=reconcileOkxDemoCashBalanceFromLedger({mode:"demo",openingSnapshot:snapshot(50,openingTime),
  closingSnapshot:snapshot(59.88,closingTime),ledger});
 assert.equal(result.matchedWithinTolerance,true);
 assert.equal(result.accountBillsFreshnessVerified,false);
 assert.equal(result.status,"ACCOUNT_BILLS_FRESHNESS_UNVERIFIED");
});

test("durable cash reconciliation marks freshness only after a completed incremental cycle",()=>{
 const rows=[bill("900",openingTime+1000,1,11,10),bill("899",openingTime+2000,2,1,-0.1),bill("898",openingTime+3000,8,173,-0.02)];
 const ledger={
  getAccountBills:()=>rows.map(raw=>({raw})),
  getAccountBillsCheckpoint:()=>({cursorBillId:"898",complete:true,pagesCommitted:2,rowsCommitted:3,updatedAt:99}),
  getIncrementalRefreshState:()=>({status:"COMPLETE",lastSuccessfulHighWaterBillId:"900",targetHighWaterBillId:null,updatedAt:100})
 };
 const result=reconcileOkxDemoCashBalanceFromLedger({mode:"demo",openingSnapshot:snapshot(50,openingTime),
  closingSnapshot:snapshot(59.88,closingTime),ledger});
 assert.equal(result.accountBillsFreshnessVerified,true);
 assert.equal(result.status,"MATCHED_NOT_PROOF_OF_COMPLETENESS");
});
