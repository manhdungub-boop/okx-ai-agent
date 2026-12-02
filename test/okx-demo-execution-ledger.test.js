import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OkxDemoExecutionLedger, OKX_DEMO_EXECUTION_STATES as S } from "../src/okx-demo-execution-ledger.js";

function fixture({clock=()=>1800000000000}={}) {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: { exec(query, ...bindings) {
      const statement = db.prepare(query);
      if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return { toArray: () => statement.all(...bindings) };
      statement.run(...bindings);
      return { toArray: () => [] };
    }},
    transactionSync(callback) {
      db.exec("BEGIN IMMEDIATE");
      try { const result = callback(); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
  };
  const cryptoProvider = globalThis.crypto;
  const authority = Object.freeze({ trustedReviewerBoundary: true });
  const ledger = new OkxDemoExecutionLedger({storage},{scopeId:"demo-account-scope-1",cryptoProvider,clock,approvalAuthority:authority});
  return {db,ledger,authority};
}
const now=1800000000000;
const policy={capitalUsdt:50,maxLeverage:2,maxAggregateExposureUsdt:50,maxConcurrentPositions:3,maxSnapshotAgeMs:10000,maxMarketDataAgeMs:5000};
const proposal=(instrumentId="BTC-USDT-SWAP",notionalUsdt=20,clientOrderId="cl-1",algoClientOrderId="algo-1",leverage=2)=>{
 const body={instId:instrumentId,tdMode:"isolated",clOrdId:clientOrderId,side:"buy",ordType:"limit",px:"20000",sz:"1",
  attachAlgoOrds:[{attachAlgoClOrdId:algoClientOrderId,tpTriggerPx:"22000",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"19000",slTriggerPxType:"mark",slOrdPx:"-1"}]};
 return {mode:"demo",product:"SWAP",marginMode:"isolated",orderType:"limit",direction:"long",
  accountScopeId:"demo-account-scope-1",instrumentId,notionalUsdt,contractValue:"0.0001",clientOrderId,algoClientOrderId,positionMode:"net_mode",posSide:"net",
  side:"long",leverage,sz:"1",px:"20000",tpTriggerPx:"22000",slTriggerPx:"19000",triggerPxType:"mark",
  orderBodyJson:JSON.stringify(body)};
};
const risk=(equityUsdt=50,openPositions=[])=>({approved:true,policy,snapshot:{observedAt:now,equityUsdt,openPositions}});
async function prepared(ledger, values={}) {
  const p=proposal(values.instrumentId,values.notionalUsdt,values.clientOrderId,values.algoClientOrderId,values.leverage??2);
  const intentNow=values.now??now;
  p.marketDataTimestamp=intentNow;
  const riskDecision=risk(values.equityUsdt??50);
  riskDecision.snapshot.observedAt=values.observedAt??intentNow;
  const result=await ledger.createIntent({intentId:values.intentId||"intent-1",proposal:p,riskDecision,now:intentNow,expiresAt:intentNow+60000});
  return {result,p};
}

test("persists immutable Demo intent, approval, and one-time submission claim",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.equal(result.state,S.AWAITING_APPROVAL);
  assert.match(result.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(ledger.getIntent("intent-1").proposal.instrumentId,"BTC-USDT-SWAP");
  assert.throws(()=>ledger.getIntent("intent-1").proposal.notionalUsdt=999);
  assert.equal(ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer@example.test",authority,now}).approved,true);
  const claim=ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  assert.equal(claim.claimed,true);
  assert.equal(claim.state,S.SUBMITTING);
  assert.equal(ledger.getNextReconciliationAt(),now+15000);
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now}),/INTENT_NOT_APPROVED/);
  assert.deepEqual(ledger.getEvents("intent-1").map(e=>e.event_type),["AWAITING_APPROVAL","APPROVED","SUBMITTING"]);
 } finally {db.close();}
});

test("approval uses the ledger transaction clock after reviewer authentication",async()=>{
 let ledgerNow=now;
 const {db,ledger,authority}=fixture({clock:()=>ledgerNow});
 try {
  const {result}=await prepared(ledger,{intentId:"slow-review"});
  ledgerNow=now+60001;
  const approval=ledger.approveIntent({intentId:"slow-review",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE slow-review",reviewer:"reviewer",authority,now});
  assert.deepEqual(approval,{approved:false,reason:"APPROVAL_EXPIRED",intentId:"slow-review"});
  assert.equal(ledger.getIntent("slow-review").state,S.EXPIRED);
  assert.equal(ledger.getIntent("slow-review").reserved_notional_usdt,0);
 } finally {db.close();}
});

test("submission claim samples the trusted ledger clock after external account and leverage reads",async()=>{
  let ledgerNow=now;
  const {db,ledger,authority}=fixture({clock:()=>ledgerNow});
  try {
    const {result}=await prepared(ledger,{intentId:"slow-submission-claim"});
    ledger.approveIntent({intentId:"slow-submission-claim",fingerprint:result.fingerprint,
      confirmationPhrase:"APPROVE slow-submission-claim",reviewer:"reviewer",authority,now});
    ledgerNow=now+policy.maxSnapshotAgeMs+1;
    assert.throws(()=>ledger.claimSubmission({
      intentId:"slow-submission-claim",fingerprint:result.fingerprint,
      reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now
    }),/RISK_SNAPSHOT_STALE/);
    assert.equal(ledger.getIntent("slow-submission-claim").state,S.APPROVED);
  } finally {db.close();}
});

test("reserves aggregate exposure and instrument slots before approval",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  await prepared(ledger,{intentId:"first",notionalUsdt:30,clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  await assert.rejects(()=>prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",notionalUsdt:25,clientOrderId:"cl-b",algoClientOrderId:"algo-b"}),/AGGREGATE_EXPOSURE_LIMIT/);
  await assert.rejects(()=>prepared(ledger,{intentId:"third",instrumentId:"BTC-USDT-SWAP",notionalUsdt:10,clientOrderId:"cl-c",algoClientOrderId:"algo-c"}),/DUPLICATE_RESERVED_INSTRUMENT/);
 } finally {db.close();}
});

test("submission claim rechecks aggregate positions plus other active reservations atomically",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{intentId:"first",notionalUsdt:20,clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  const other=await prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",notionalUsdt:20,clientOrderId:"cl-b",algoClientOrderId:"algo-b"});
  ledger.approveIntent({intentId:"first",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE first",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"first",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[{instrumentId:"SOL-USDT-SWAP",notionalUsdt:15,marginUsdt:7.5}]},policy:{...policy,maxAggregateExposureUsdt:50},now}),/AGGREGATE_EXPOSURE_LIMIT/);
  assert.equal(ledger.getIntent("first").state,S.APPROVED);
  assert.equal(ledger.getIntent("second").state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});

test("stale observations, fingerprint mismatch, and expiry fail closed",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:"0".repeat(64),confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now}),/APPROVAL_FINGERPRINT_OR_PHRASE_MISMATCH/);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now-20000,equityUsdt:50,openPositions:[]},policy,now}),/RISK_SNAPSHOT_STALE/);
 } finally {db.close();}
});




test("local preflight failure releases its reservation without freezing the account scope",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  const failed=ledger.recordPreflightFailure({intentId:"intent-1",reason:"LOCAL_SIGNING_FAILED",now:now+1});
  assert.equal(failed.state,S.LOCAL_FAILED);
  assert.equal(failed.scopeFrozen,false);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  assert.equal(ledger.getFreeze().frozen,false);
  assert.equal(ledger.getEvents("intent-1").at(-1).event_type,"LOCAL_PREFLIGHT_FAILED");
 } finally {db.close();}
});

test("abandoned claim without POST-start marker recovers as local failure",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  assert.equal(ledger.recoverAbandonedSubmissions({now:now+20000,timeoutMs:1000}),1);
  assert.equal(ledger.getIntent("intent-1").state,S.LOCAL_FAILED);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  assert.equal(ledger.getFreeze().frozen,false);
 } finally {db.close();}
});

test("abandoned claim after durable POST-start marker recovers as UNKNOWN and freezes scope",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.markPostStarted({intentId:"intent-1",now:now+1});
  assert.equal(ledger.recoverAbandonedSubmissions({now:now+20000,timeoutMs:1000}),1);
  assert.equal(ledger.getIntent("intent-1").state,S.UNKNOWN);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,20);
  assert.equal(ledger.getFreeze().frozen,true);
 } finally {db.close();}
});

test("unknown submission freezes new entries until read-only reconciliation proves terminal flat",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.equal(ledger.getFreeze().frozen,true);
  await assert.rejects(()=>prepared(ledger,{intentId:"intent-blocked",instrumentId:"ETH-USDT-SWAP",
   notionalUsdt:10,clientOrderId:"cl-blocked",algoClientOrderId:"algo-blocked"}),/ACCOUNT_SCOPE_FROZEN/);
  const acknowledged=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"ACKNOWLEDGED",clOrdId:"cl-1",observedAt:now+1000,
   exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:20,positionNotionalUsdt:0,
   reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:false
  }});
  assert.equal(acknowledged.scopeFrozen,true);
  const terminal=ledger.recordReconciliation({intentId:"intent-1",now:now+2000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,
   reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:true
  }});
  assert.equal(terminal.scopeFrozen,false);
  assert.equal(ledger.getFreeze().frozen,false);
 } finally {db.close();}
});

async function freezeWithPendingIntent({secondExpiresAt=now+60000}={}) {
 const fixtureState=fixture();
 const {db,ledger,authority}=fixtureState;
 const first=await prepared(ledger,{intentId:"freeze-owner",notionalUsdt:20,clientOrderId:"cl-freeze",algoClientOrderId:"algo-freeze"});
 const secondProposal=proposal("ETH-USDT-SWAP",20,"cl-pending","algo-pending");
 await ledger.createIntent({intentId:"pending",proposal:secondProposal,riskDecision:risk(),now,expiresAt:secondExpiresAt});
 ledger.approveIntent({intentId:"freeze-owner",fingerprint:first.result.fingerprint,
  confirmationPhrase:"APPROVE freeze-owner",reviewer:"reviewer",authority,now});
 ledger.claimSubmission({intentId:"freeze-owner",fingerprint:first.result.fingerprint,
  reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
 ledger.recordSubmissionOutcome({intentId:"freeze-owner",outcome:"UNKNOWN",now});
 ledger.recordReconciliation({intentId:"freeze-owner",now:now+1000,observation:{
  verified:true,state:"CANCELED",clOrdId:"cl-freeze",observedAt:now+1000,
  exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0",
  cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,
  reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:true
 }});
 return fixtureState;
}

async function finishFreezeRecovery(ledger) {
 const result=ledger.recordReconciliation({intentId:"freeze-owner",now:now+7000,observation:{
  verified:true,state:"CANCELED",clOrdId:"cl-freeze",observedAt:now+7000,
  exchangeOrderUpdatedAt:now+7000,accountSnapshotAt:now+7000,filledSize:"0",
  cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,
  reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:true
 }});
 assert.equal(result.scopeFrozen,false);
 assert.equal(ledger.getFreeze().frozen,false);
 assert.equal(ledger.getNextReconciliationAt(),null);
}

test("verified terminal freeze ownership is released when another pending intent is rejected",async()=>{
 const {db,ledger,authority}=await freezeWithPendingIntent();
 try {
  assert.equal(ledger.getFreeze().frozen,true);
  assert.equal(ledger.listReconciliationCandidates({now:now+6000}).some(item=>item.intentId==="freeze-owner"),false);
  ledger.rejectIntent({intentId:"pending",fingerprint:ledger.getIntent("pending").fingerprint,
   confirmationPhrase:"REJECT pending",reviewer:"reviewer",authority,now:now+6000});
  assert.equal(ledger.getFreeze().frozen,false);
  assert.equal(ledger.listReconciliationCandidates({now:now+6000}).some(item=>item.intentId==="freeze-owner"),false);
 } finally {db.close();}
});

test("verified terminal freeze ownership is released when another pending intent expires",async()=>{
 const {db,ledger}=await freezeWithPendingIntent({secondExpiresAt:now+5000});
 try {
  ledger.listReconciliationCandidates({now:now+6000});
  assert.equal(ledger.getIntent("pending").state,S.EXPIRED);
  assert.equal(ledger.getFreeze().frozen,false);
  assert.equal(ledger.listReconciliationCandidates({now:now+6000}).some(item=>item.intentId==="freeze-owner"),false);
 } finally {db.close();}
});

test("submission rejection cannot release reservation without read-only exchange reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  assert.throws(()=>ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"REJECTED",now}),/INVALID_SUBMISSION_OUTCOME/);
  assert.equal(ledger.getIntent("intent-1").state,S.SUBMITTING);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,20);
 } finally {db.close();}
});

test("position reconciliation cannot use a snapshot taken before the fill observation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now-1,
   filledSize:"1",cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   protectionVerified:true,parentTerminal:true,positionReconciled:true
  }}),/INVALID_RECONCILIATION_OBSERVATION/);
 } finally {db.close();}
});

test("acknowledged unfilled parent does not freeze merely because attached TP/SL is pending",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const ack=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"ACKNOWLEDGED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:20,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:false,parentTerminal:false,positionReconciled:false
  }});
  assert.equal(ack.state,"ACKNOWLEDGED");
  assert.equal(ack.scopeFrozen,false);
  assert.equal(ack.reservedNotionalUsdt,20);
 } finally {db.close();}
});

test("unprotected partial fill freezes the whole scope until terminal position and protection reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const partial=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.2",
   cumulativeFilledNotionalUsdt:4,remainingOrderNotionalUsdt:16,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:false,parentTerminal:false,positionReconciled:false
  }});
  assert.equal(partial.state,S.PARTIALLY_FILLED_UNPROTECTED);
  assert.equal(partial.scopeFrozen,true);
  const terminal=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0.2",
   cumulativeFilledNotionalUsdt:4,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:4,
   protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(terminal.state,S.CANCELED);
  assert.equal(terminal.scopeFrozen,false);
  assert.equal(ledger.getReconciliations("intent-1").length,2);
  assert.throws(()=>db.prepare("UPDATE okx_demo_execution_reconciliations SET state='UNKNOWN'").run(),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_execution_reconciliations").run(),/append-only/);
 } finally {db.close();}
});




test("moves reconciled filled exposure out of the pending-order reservation exactly once",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const rec=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:15,positionNotionalUsdt:5.5,reconciledFilledNotionalUsdt:5,
   protectionVerified:true,parentTerminal:false,positionReconciled:true
  }});
  assert.equal(rec.reservedNotionalUsdt,15);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,15);
  ledger.clock=()=>now+1;
  const nextProposal=proposal("SOL-USDT-SWAP",29.5,"cl-next","algo-next");
  const next=await ledger.createIntent({intentId:"intent-next",proposal:nextProposal,
   riskDecision:{approved:true,policy,snapshot:{observedAt:now+1,equityUsdt:50,openPositions:[{instrumentId:"BTC-USDT-SWAP",notionalUsdt:5.5,marginUsdt:2.75}]}},
   now:now+1,expiresAt:now+60001});
  assert.equal(next.state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});


test("rejects risk snapshots older than a fill whose reservation was released",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const first=await prepared(ledger,{intentId:"fill-owner",notionalUsdt:20,clientOrderId:"cl-fill",algoClientOrderId:"algo-fill"});
  const second=await prepared(ledger,{intentId:"next-entry",instrumentId:"ETH-USDT-SWAP",notionalUsdt:20,clientOrderId:"cl-next-entry",algoClientOrderId:"algo-next-entry"});
  ledger.approveIntent({intentId:"fill-owner",fingerprint:first.result.fingerprint,confirmationPhrase:"APPROVE fill-owner",reviewer:"reviewer",authority,now});
  ledger.approveIntent({intentId:"next-entry",fingerprint:second.result.fingerprint,confirmationPhrase:"APPROVE next-entry",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"fill-owner",fingerprint:first.result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"fill-owner",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-fill",now});
  ledger.recordReconciliation({intentId:"fill-owner",now:now+1000,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-fill",observedAt:now+1000,
   exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:15,positionNotionalUsdt:5.5,
   reconciledFilledNotionalUsdt:5,protectionVerified:true,parentTerminal:false,positionReconciled:true
  }});
  ledger.clock=()=>now+1001;
  await assert.rejects(()=>prepared(ledger,{intentId:"stale-proposal",instrumentId:"BTC-USDT-SWAP",notionalUsdt:5,
   clientOrderId:"cl-stale",algoClientOrderId:"algo-stale"}),/RISK_SNAPSHOT_PREDATES_RECONCILED_FILL/);
  await assert.rejects(()=>prepared(ledger,{intentId:"equal-watermark-proposal",instrumentId:"BTC-USDT-SWAP",notionalUsdt:5,
   clientOrderId:"cl-equal",algoClientOrderId:"algo-equal",now:now+1000,observedAt:now+1000}),/RISK_SNAPSHOT_PREDATES_RECONCILED_FILL/);
  const staleState={observedAt:now+500,equityUsdt:50,openPositions:[
   {instrumentId:"BTC-USDT-SWAP",notionalUsdt:5.5,marginUsdt:2.75}
  ]};
  assert.throws(()=>ledger.claimSubmission({intentId:"next-entry",fingerprint:second.result.fingerprint,
   reconciledState:staleState,policy,now:now+1001}),/RISK_SNAPSHOT_PREDATES_RECONCILED_FILL/);
  assert.throws(()=>ledger.claimSubmission({intentId:"next-entry",fingerprint:second.result.fingerprint,
   reconciledState:{...staleState,observedAt:now+1000},policy,now:now+1001}),/RISK_SNAPSHOT_PREDATES_RECONCILED_FILL/);
  assert.equal(ledger.getIntent("next-entry").state,S.APPROVED);
  const fresh=ledger.claimSubmission({intentId:"next-entry",fingerprint:second.result.fingerprint,
   reconciledState:{...staleState,observedAt:now+1001},policy,now:now+1001});
  assert.equal(fresh.claimed,true);
 } finally {db.close();}
});

test("continues monitoring a terminal filled order until its position is flat",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const open=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   protectionVerified:true,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(open.reservedNotionalUsdt,0);
  assert.equal(ledger.getNextReconciliationAt(),now+5000);
  assert.ok(ledger.listReconciliationCandidates({now:now+5000}).some(item=>item.intentId==="intent-1"));
  ledger.recordReconciliation({intentId:"intent-1",now:now+6000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+6000,exchangeOrderUpdatedAt:now+6000,accountSnapshotAt:now+6000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:20,
   protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(ledger.listReconciliationCandidates({now:now+7000}).some(item=>item.intentId==="intent-1"),false);
  assert.equal(ledger.getNextReconciliationAt(),null);
 } finally {db.close();}
});

test("fill observed before position snapshot remains fully reserved and is not undercounted",async()=>{
 let ledgerNow=now;
 const {db,ledger,authority}=fixture({clock:()=>ledgerNow});
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const filled=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:true,parentTerminal:true,positionReconciled:false
  }});
  assert.equal(filled.state,"FILLED");
  assert.equal(filled.reservedNotionalUsdt,20);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,20);
  await assert.rejects(()=>prepared(ledger,{intentId:"intent-next",instrumentId:"ETH-USDT-SWAP",notionalUsdt:31,clientOrderId:"cl-next",algoClientOrderId:"algo-next"}),/AGGREGATE_EXPOSURE_LIMIT/);
  const settled=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   protectionVerified:true,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(settled.reservedNotionalUsdt,0);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  ledgerNow=now+1001;
  const nextAfterPosition=await prepared(ledger,{intentId:"intent-next-2",instrumentId:"ETH-USDT-SWAP",notionalUsdt:30,clientOrderId:"cl-next-2",algoClientOrderId:"algo-next-2",observedAt:now+1001,now:now+1001});
  assert.equal(nextAfterPosition.result.state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});

test("terminal canceled partial fill remains reserved until position snapshot includes it",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const canceled=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:true,parentTerminal:true,positionReconciled:false
  }});
  assert.equal(canceled.reservedNotionalUsdt,5);
  const flat=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:5,
   protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(flat.reservedNotionalUsdt,0);
  assert.equal(flat.scopeFrozen,false);
 } finally {db.close();}
});

test("expired pending approvals transition terminal and release their reservation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const first=proposal("BTC-USDT-SWAP",20,"cl-expired","algo-expired");
  await ledger.createIntent({intentId:"expired-intent",proposal:first,riskDecision:risk(),now,expiresAt:now+1000});
  const second=proposal("BTC-USDT-SWAP",20,"cl-fresh","algo-fresh");
  ledger.clock=()=>now+1000;
  const fresh=await ledger.createIntent({intentId:"fresh-intent",proposal:second,riskDecision:risk(),now:now+1000,expiresAt:now+61000});
  assert.equal(fresh.state,S.AWAITING_APPROVAL);
  assert.equal(ledger.getIntent("expired-intent").state,S.EXPIRED);
  assert.deepEqual(ledger.getEvents("expired-intent").map(e=>e.event_type),["AWAITING_APPROVAL","EXPIRED"]);
 } finally {db.close();}
});



test("reviewer approval and rejection require the trusted authentication capability",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.equal(ledger.approvalAuthority,undefined);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"spoofed-reviewer",now}),/APPROVAL_AUTHORITY_REQUIRED/);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"spoofed-reviewer",authority:{},now}),/APPROVAL_AUTHORITY_REQUIRED/);
  assert.equal(ledger.getIntent("intent-1").state,S.AWAITING_APPROVAL);
  assert.equal(ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer@example.test",authority,now}).approved,true);
 } finally {db.close();}
});

test("human rejection atomically releases a pending reservation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:40});
  const rejected=ledger.rejectIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"REJECT intent-1",reviewer:"reviewer@example.test",authority,now});
  assert.equal(rejected.rejected,true);
  assert.equal(ledger.getIntent("intent-1").state,S.REJECTED);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  assert.equal(ledger.getIntent("intent-1").rejected_at,now);
  assert.equal(ledger.getIntent("intent-1").approved_at,null);
  const next=await prepared(ledger,{intentId:"intent-next",instrumentId:"ETH-USDT-SWAP",notionalUsdt:40,clientOrderId:"cl-next",algoClientOrderId:"algo-next"});
  assert.equal(next.result.state,S.AWAITING_APPROVAL);
  assert.deepEqual(ledger.getEvents("intent-1").map(e=>e.event_type),["AWAITING_APPROVAL","REJECTED"]);
 } finally {db.close();}
});

test("submission cannot loosen the risk policy after approval",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({
   intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},
   policy:{...policy,maxAggregateExposureUsdt:100},now
  }),/RISK_POLICY_CHANGED_AFTER_APPROVAL/);
 } finally {db.close();}
});



test("any approved risk-policy field change invalidates the one-time approval",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({
   intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},
   policy:{...policy,maxDailyLossUsdt:1},now
  }),/RISK_POLICY_CHANGED_AFTER_APPROVAL/);
  assert.equal(ledger.getIntent("intent-1").state,S.APPROVED);
 } finally {db.close();}
});

test("rejects stale position snapshots and regressing cumulative fills",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"ACKNOWLEDGED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now-20000,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:20,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:false,
   protectionVerified:false,parentTerminal:false
  }}),/RECONCILIATION_OBSERVATION_STALE/);
  ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,
   filledSize:"0.5",cumulativeFilledNotionalUsdt:10,remainingOrderNotionalUsdt:10,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:false,
   protectionVerified:false,parentTerminal:false
  }});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"0.4",cumulativeFilledNotionalUsdt:8,remainingOrderNotionalUsdt:12,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:false,
   protectionVerified:false,parentTerminal:false
  }}),/CUMULATIVE_FILL_SIZE_REGRESSION/);
 } finally {db.close();}
});


test("recovers a crashed SUBMITTING intent as UNKNOWN and schedules read-only reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.markPostStarted({intentId:"intent-1",now:now+1});
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+1000}),[]);
  const due=ledger.listReconciliationCandidates({now:now+16000,submissionTimeoutMs:15000});
  assert.equal(ledger.getIntent("intent-1").state,S.UNKNOWN);
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
  assert.equal(due[0].state,S.UNKNOWN);
  assert.equal(due[0].nextReconcileAt,now+16000);
  assert.equal(ledger.getEvents("intent-1").some(e=>e.event_type==="SUBMISSION_RECOVERED_AS_UNKNOWN"),true);
 } finally {db.close();}
});

test("expired approvals are excluded from reconciliation and release reservations",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  await prepared(ledger,{notionalUsdt:40});
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+60000}),[]);
  assert.equal(ledger.getIntent("intent-1").state,S.EXPIRED);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  assert.equal(ledger.getIntent("intent-1").next_reconcile_at,null);
 } finally {db.close();}
});


test("unresolved order lookups persist a retry deadline for the Durable Object alarm",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const deferred=ledger.deferReconciliation({intentId:"intent-1",reason:"ORDER_LOOKUP_NOT_FOUND",now,retryAfterMs:15000});
  assert.equal(deferred.nextReconcileAt,now+15000);
  assert.equal(ledger.getNextReconciliationAt(),now+15000);
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+5000}),[]);
  const due=ledger.listReconciliationCandidates({now:now+15000});
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
 } finally {db.close();}
});

test("append-only event history rejects update and delete",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  await prepared(ledger);
  assert.throws(()=>db.prepare("UPDATE okx_demo_execution_events SET event_type='CORRUPTED'").run(),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM okx_demo_execution_events").run(),/append-only/);
 } finally {db.close();}
});


test("proposal expiry and snapshot freshness are checked against the clock inside the transaction", async () => {
  const {db,ledger}=fixture();
  try {
    ledger.clock=()=>now+60000;
    await assert.rejects(() => prepared(ledger,{intentId:"expired-during-hash"}), /INVALID_EXECUTION_INTENT/);
    assert.equal(ledger.getIntent("expired-during-hash"),null);
  } finally {db.close();}
});


test("atomically caps open-position plus concurrent pending margin at current equity", async () => {
 const {db,ledger}=fixture();
 try {
  await prepared(ledger,{intentId:"margin-first",notionalUsdt:15,leverage:1,clientOrderId:"cl-margin-a",algoClientOrderId:"algo-margin-a",equityUsdt:25});
  await assert.rejects(()=>prepared(ledger,{intentId:"margin-second",instrumentId:"ETH-USDT-SWAP",notionalUsdt:11,leverage:1,clientOrderId:"cl-margin-b",algoClientOrderId:"algo-margin-b",equityUsdt:25}),/AGGREGATE_MARGIN_LIMIT/);
 } finally {db.close();}
});

test("safe reconciliation of another intent cannot clear an unresolved terminal-position freeze",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const first=await prepared(ledger,{intentId:"terminal-open",notionalUsdt:20,clientOrderId:"cl-open",algoClientOrderId:"algo-open"});
  const second=await prepared(ledger,{intentId:"terminal-flat",instrumentId:"ETH-USDT-SWAP",notionalUsdt:10,clientOrderId:"cl-flat",algoClientOrderId:"algo-flat"});
  ledger.approveIntent({intentId:"terminal-open",fingerprint:first.result.fingerprint,confirmationPhrase:"APPROVE terminal-open",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"terminal-open",fingerprint:first.result.fingerprint,reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"terminal-open",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-open",now});
  ledger.recordReconciliation({intentId:"terminal-open",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-open",observedAt:now,exchangeOrderFillAt:now,exchangeOrderUpdatedAt:now,
   accountSnapshotAt:now,filledSize:"1",cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,protectionVerified:true,parentTerminal:true,positionReconciled:true
  }});
  ledger.approveIntent({intentId:"terminal-flat",fingerprint:second.result.fingerprint,confirmationPhrase:"APPROVE terminal-flat",reviewer:"reviewer",authority,now});
   ledger.clock=()=>now+1;
  ledger.claimSubmission({intentId:"terminal-flat",fingerprint:second.result.fingerprint,
   reconciledState:{observedAt:now+1,equityUsdt:50,openPositions:[{instrumentId:"BTC-USDT-SWAP",notionalUsdt:20,marginUsdt:10}]},policy,now:now+1});
  ledger.recordSubmissionOutcome({intentId:"terminal-flat",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-flat",now:now+1});
  ledger.recordReconciliation({intentId:"terminal-flat",now:now+1,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-flat",observedAt:now+1,exchangeOrderFillAt:now+1,exchangeOrderUpdatedAt:now+1,
   accountSnapshotAt:now+1,filledSize:"1",cumulativeFilledNotionalUsdt:10,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:10,protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  ledger.freezeScope({intentId:"terminal-open",reason:"POSITION_RECONCILIATION_READ_FAILED",now:now+1000});
  assert.equal(ledger.getFreeze().frozen,true);
  ledger.recordReconciliation({intentId:"terminal-flat",now:now+2000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-flat",observedAt:now+2000,exchangeOrderFillAt:now,exchangeOrderUpdatedAt:now,
   accountSnapshotAt:now+2000,filledSize:"1",cumulativeFilledNotionalUsdt:10,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:10,protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(ledger.getFreeze().frozen,true);
  assert.ok(ledger.listReconciliationCandidates({now:now+6000}).some(x=>x.intentId==="terminal-open"));
 } finally {db.close();}
});

test("final POST marker ignores caller time and rechecks approval expiry using the ledger clock",async()=>{
 let ledgerNow=now;
 const {db,ledger,authority}=fixture({clock:()=>ledgerNow});
 try {
  const {result}=await prepared(ledger,{intentId:"post-expiry"});
  ledger.approveIntent({intentId:"post-expiry",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE post-expiry",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"post-expiry",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledgerNow=now+60001;
  assert.throws(()=>ledger.markPostStarted({intentId:"post-expiry",now}),/APPROVAL_EXPIRED_AT_POST_BOUNDARY/);
  assert.equal(ledger.getIntent("post-expiry").post_started_at,null);
 } finally {db.close();}
});

test("final POST marker refuses to cross the boundary after an account scope freeze",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{intentId:"post-frozen"});
  ledger.approveIntent({intentId:"post-frozen",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE post-frozen",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"post-frozen",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.freezeScope({intentId:"post-frozen",reason:"MONITOR_FAILED",now:now+1});
  assert.throws(()=>ledger.markPostStarted({intentId:"post-frozen"}),/ACCOUNT_SCOPE_FROZEN/);
  assert.equal(ledger.getIntent("post-frozen").post_started_at,null);
 } finally {db.close();}
});

test("clears a safe terminal freeze when the blocking pending approval expires",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const terminal=await prepared(ledger,{intentId:"safe-terminal",notionalUsdt:20,clientOrderId:"cl-safe",algoClientOrderId:"algo-safe"});
  await prepared(ledger,{intentId:"expiring-pending",instrumentId:"ETH-USDT-SWAP",notionalUsdt:10,clientOrderId:"cl-pending",algoClientOrderId:"algo-pending"});
  ledger.approveIntent({intentId:"safe-terminal",fingerprint:terminal.result.fingerprint,
   confirmationPhrase:"APPROVE safe-terminal",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"safe-terminal",fingerprint:terminal.result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"safe-terminal",outcome:"UNKNOWN",now});
  ledger.recordReconciliation({intentId:"safe-terminal",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-safe",observedAt:now,exchangeOrderFillAt:now,exchangeOrderUpdatedAt:now,
   accountSnapshotAt:now,filledSize:"1",cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:20,protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(ledger.getFreeze().frozen,true);
  const due=ledger.listReconciliationCandidates({now:now+60001});
  assert.equal(ledger.getIntent("expiring-pending").state,S.EXPIRED);
  assert.equal(due.some(item=>item.intentId==="safe-terminal"),false);
  assert.equal(ledger.getFreeze().frozen,false);
 } finally {db.close();}
});


test("REJECTED freeze owner remains alarm-eligible until position reconciliation is verified",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const owner=await prepared(ledger,{intentId:"rejected-owner",clientOrderId:"cl-rejected",algoClientOrderId:"algo-rejected"});
  await prepared(ledger,{intentId:"other-pending",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-pending",algoClientOrderId:"algo-pending"});
  ledger.approveIntent({intentId:"rejected-owner",fingerprint:owner.result.fingerprint,
   confirmationPhrase:"APPROVE rejected-owner",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"rejected-owner",fingerprint:owner.result.fingerprint,
   reconciledState:{observedAt:now,equityUsdt:50,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"rejected-owner",outcome:"UNKNOWN",now});
  const uncertain={verified:true,state:"REJECTED",clOrdId:"cl-rejected",observedAt:now+1,
   exchangeOrderFillAt:now+1,exchangeOrderUpdatedAt:now+1,accountSnapshotAt:now+1,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,protectionVerified:false,
   parentTerminal:true,positionReconciled:false};
  ledger.recordReconciliation({intentId:"rejected-owner",observation:uncertain,now:now+1});
  assert.equal(ledger.getIntent("rejected-owner").state,S.REJECTED);
  assert.equal(ledger.getFreeze().frozen,true);
  assert.equal(ledger.getNextReconciliationAt(),now+5001);
  const due=ledger.listReconciliationCandidates({now:now+5001});
  assert.ok(due.some(item=>item.intentId==="rejected-owner"&&item.state===S.REJECTED));
  assert.equal(ledger.deferReconciliation({intentId:"rejected-owner",reason:"POSITION_NOT_VERIFIED",now:now+5001,retryAfterMs:5000}).nextReconcileAt,now+10001);
  ledger.listReconciliationCandidates({now:now+60000});
  assert.equal(ledger.getIntent("other-pending").state,S.EXPIRED);
  assert.equal(ledger.getFreeze().frozen,true);
  ledger.recordReconciliation({intentId:"rejected-owner",observation:{
   ...uncertain,observedAt:now+60001,exchangeOrderFillAt:now+60001,
   exchangeOrderUpdatedAt:now+60001,accountSnapshotAt:now+60001,positionReconciled:true
  },now:now+60001});
  assert.equal(ledger.getFreeze().frozen,false);
  assert.equal(ledger.getNextReconciliationAt(),null);
 } finally {db.close();}
});

test("monitor-wide SQL freeze survives ordinary expiry until a complete monitor pass clears it",async()=>{
 const {db,ledger}=fixture();
 try {
  await prepared(ledger,{intentId:"pending-before-monitor-failure"});
  ledger.freezeScopeForMonitorFailure({now});
  assert.deepEqual(ledger.getFreeze(),{frozen:true,reason:"MONITOR_FAILED"});
  await assert.rejects(()=>prepared(ledger,{intentId:"blocked-by-monitor-failure"}),/ACCOUNT_SCOPE_FROZEN/);
  ledger.listReconciliationCandidates({now:now+60001});
  assert.equal(ledger.getIntent("pending-before-monitor-failure").state,S.EXPIRED);
  assert.deepEqual(ledger.getFreeze(),{frozen:true,reason:"MONITOR_FAILED"});
  assert.equal(ledger.clearMonitorFailureFreeze({now:now+60002}),true);
  assert.deepEqual(ledger.getFreeze(),{frozen:false,reason:null});
 } finally {db.close();}
});
