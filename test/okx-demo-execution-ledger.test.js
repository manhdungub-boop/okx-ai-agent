import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OkxDemoExecutionLedger, OKX_DEMO_EXECUTION_STATES as S } from "../src/okx-demo-execution-ledger.js";

function fixture() {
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
  const ledger = new OkxDemoExecutionLedger({storage},{scopeId:"demo-account-scope-1",cryptoProvider,clock:()=>1800000000000,approvalAuthority:authority,recoveryAccountScope:"demo-account-scope-1"});
  return {db,ledger,authority,storage};
}
const now=1800000000000;
const policy={maxAggregateExposureUsdt:50,maxConcurrentPositions:3,maxSnapshotAgeMs:10000};
const proposal=(instrumentId="BTC-USDT-SWAP",notionalUsdt=20,clientOrderId="cl-1",algoClientOrderId="algo-1")=>{
 const body={instId:instrumentId,tdMode:"isolated",clOrdId:clientOrderId,side:"buy",ordType:"limit",px:"20000",sz:"1",
  attachAlgoOrds:[{attachAlgoClOrdId:algoClientOrderId,tpTriggerPx:"22000",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"19000",slTriggerPxType:"mark",slOrdPx:"-1"}]};
 return {mode:"demo",product:"SWAP",marginMode:"isolated",orderType:"limit",direction:"long",
  accountScopeId:"demo-account-scope-1",instrumentId,notionalUsdt,contractValue:"0.0001",clientOrderId,algoClientOrderId,positionMode:"net_mode",posSide:"net",
  side:"long",sz:"1",px:"20000",tpTriggerPx:"22000",slTriggerPx:"19000",triggerPxType:"mark",
  orderBodyJson:JSON.stringify(body)};
};
const risk=()=>({approved:true,policy,snapshot:{observedAt:now,openPositions:[]}});
async function prepared(ledger, values={}) {
  const p=proposal(values.instrumentId,values.notionalUsdt,values.clientOrderId,values.algoClientOrderId);
  const result=await ledger.createIntent({intentId:values.intentId||"intent-1",proposal:p,riskDecision:risk(),now,expiresAt:now+60000});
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
  const claim=ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  assert.equal(claim.claimed,true);
  assert.equal(claim.state,S.SUBMITTING);
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now}),/INTENT_NOT_APPROVED/);
  assert.deepEqual(ledger.getEvents("intent-1").map(e=>e.event_type),["AWAITING_APPROVAL","APPROVED","SUBMITTING"]);
 } finally {db.close();}
});

test("rechecks approval expiry against the ledger clock after async fingerprinting",async()=>{
 const {db,ledger}=fixture();
 try {
  ledger.clock=()=>now+1000;
  await assert.rejects(()=>ledger.createIntent({
   intentId:"late-intent",proposal:proposal(),riskDecision:risk(),now,expiresAt:now+500
  }),/EXECUTION_INTENT_EXPIRED/);
  assert.equal(ledger.getIntent("late-intent"),null);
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
  assert.throws(()=>ledger.claimSubmission({intentId:"first",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[{instrumentId:"SOL-USDT-SWAP",notionalUsdt:15}]},policy:{...policy,maxAggregateExposureUsdt:50},now}),/AGGREGATE_EXPOSURE_LIMIT/);
  assert.equal(ledger.getIntent("first").state,S.APPROVED);
  assert.equal(ledger.getIntent("second").state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});

test("submission claim rejects snapshots older than a committed position reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const first=await prepared(ledger,{intentId:"first",instrumentId:"BTC-USDT-SWAP",clientOrderId:"cl-first",algoClientOrderId:"algo-first"});
  const second=await prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-second",algoClientOrderId:"algo-second"});
  ledger.approveIntent({intentId:"first",fingerprint:first.result.fingerprint,confirmationPhrase:"APPROVE first",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"first",fingerprint:first.result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"first",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-first",now:now+500});
  ledger.recordReconciliation({intentId:"first",now:now+3000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-first",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,
   reconciledFilledNotionalUsdt:20,positionReconciled:true,protectionVerified:true,parentTerminal:true
  }});
  ledger.approveIntent({intentId:"second",fingerprint:second.result.fingerprint,confirmationPhrase:"APPROVE second",reviewer:"reviewer",authority,now:now+3000});
  assert.throws(()=>ledger.claimSubmission({
   intentId:"second",fingerprint:second.result.fingerprint,
   reconciledState:{observedAt:now+1000,openPositions:[]},policy,now:now+3000
  }),/RISK_SNAPSHOT_PRECEDES_LEDGER_RECONCILIATION/);
  const fresh=ledger.claimSubmission({
   intentId:"second",fingerprint:second.result.fingerprint,
   reconciledState:{observedAt:now+3000,openPositions:[{instrumentId:"BTC-USDT-SWAP",notionalUsdt:20}]},
   policy,now:now+3000
  });
  assert.equal(fresh.claimed,true);
 } finally {db.close();}
});

test("stale observations, fingerprint mismatch, and expiry fail closed",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:"0".repeat(64),confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now}),/APPROVAL_FINGERPRINT_OR_PHRASE_MISMATCH/);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now-20000,openPositions:[]},policy,now}),/RISK_SNAPSHOT_STALE/);
 } finally {db.close();}
});




test("unknown submission freezes new entries until read-only reconciliation proves terminal flat",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,openPositions:[]},policy,now});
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

test("submission rejection cannot release reservation without read-only exchange reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  assert.equal(ledger.getNextReconciliationAt(),now+15000);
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const rec=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:15,positionNotionalUsdt:5.5,reconciledFilledNotionalUsdt:5,
   protectionVerified:true,parentTerminal:false,positionReconciled:true
  }});
  assert.equal(rec.reservedNotionalUsdt,15);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,15);
  const nextProposal=proposal("SOL-USDT-SWAP",29.5,"cl-next","algo-next");
  const next=await ledger.createIntent({intentId:"intent-next",proposal:nextProposal,
   riskDecision:{approved:true,policy,snapshot:{observedAt:now,openPositions:[{instrumentId:"BTC-USDT-SWAP",notionalUsdt:5.5}]}},
   now,expiresAt:now+60000});
  assert.equal(next.state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});


test("fill observed before position snapshot remains fully reserved and is not undercounted",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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
  const nextAfterPosition=await prepared(ledger,{intentId:"intent-next-2",instrumentId:"ETH-USDT-SWAP",notionalUsdt:30,clientOrderId:"cl-next-2",algoClientOrderId:"algo-next-2"});
  assert.equal(nextAfterPosition.result.state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});

test("terminal canceled partial fill remains reserved until position snapshot includes it",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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
   reconciledState:{observedAt:now,openPositions:[]},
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
   reconciledState:{observedAt:now,openPositions:[]},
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.freezeScope({intentId:"intent-1",reason:"MONITOR_FAILED",now});
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+1000}),[]);
  const due=ledger.listReconciliationCandidates({now:now+16000,submissionTimeoutMs:15000});
  assert.equal(ledger.getIntent("intent-1").state,S.UNKNOWN);
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
  assert.equal(due[0].state,S.UNKNOWN);
  assert.equal(due[0].nextReconcileAt,now+16000);
  assert.equal(ledger.getEvents("intent-1").some(e=>e.event_type==="SUBMISSION_RECOVERED_AS_UNKNOWN"),true);
  assert.deepEqual(ledger.getFreeze(),{frozen:true,reason:"MONITOR_FAILED"});
 } finally {db.close();}
});



test("freeze-owning terminal intent stays scheduled until other reservations expire",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{intentId:"intent-a",clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  await prepared(ledger,{intentId:"intent-b",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-b",algoClientOrderId:"algo-b"});
  ledger.approveIntent({intentId:"intent-a",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-a",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-a",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-a",outcome:"UNKNOWN",now});
  const rejected={verified:true,state:"REJECTED",clOrdId:"cl-a",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   positionReconciled:true,protectionVerified:false,parentTerminal:true};
  const first=ledger.recordReconciliation({intentId:"intent-a",observation:rejected,now:now+1000});
  assert.equal(first.state,S.REJECTED);
  assert.equal(first.scopeFrozen,true);
  assert.ok(ledger.getNextReconciliationAt()!==null);
  const dueWhileFrozen=ledger.listReconciliationCandidates({now:now+6000});
  assert.equal(dueWhileFrozen.some(x=>x.intentId==="intent-a"),true);
  const afterExpiry=ledger.listReconciliationCandidates({now:now+60000});
  assert.equal(ledger.getIntent("intent-b").state,S.EXPIRED);
  assert.equal(afterExpiry.some(x=>x.intentId==="intent-a"),true);
  const second=ledger.recordReconciliation({intentId:"intent-a",observation:{...rejected,observedAt:now+61000,exchangeOrderUpdatedAt:now+61000,accountSnapshotAt:now+61000},now:now+61000});
  assert.equal(second.scopeFrozen,false);
  assert.deepEqual(ledger.getFreeze(),{frozen:false,reason:null});
  assert.equal(ledger.getNextReconciliationAt(),null);
 } finally {db.close();}
});

test("does not clear a scope freeze while another terminal intent still owns an unresolved failure",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const a=await prepared(ledger,{intentId:"intent-a",clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  const b=await prepared(ledger,{intentId:"intent-b",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-b",algoClientOrderId:"algo-b"});
  for(const [id,value] of [["intent-a",a],["intent-b",b]]){
   ledger.approveIntent({intentId:id,fingerprint:value.result.fingerprint,confirmationPhrase:"APPROVE "+id,reviewer:"reviewer",authority,now});
   ledger.claimSubmission({intentId:id,fingerprint:value.result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  }
  ledger.recordSubmissionOutcome({intentId:"intent-a",outcome:"UNKNOWN",now});
  ledger.recordSubmissionOutcome({intentId:"intent-b",outcome:"UNKNOWN",now});
  const rejected=id=>({verified:true,state:"REJECTED",clOrdId:id==="intent-a"?"cl-a":"cl-b",
   observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:true,
   protectionVerified:false,parentTerminal:true});
  ledger.recordReconciliation({intentId:"intent-a",observation:rejected("intent-a"),now:now+1000});
  assert.equal(ledger.getIntent("intent-a").state,S.REJECTED);
  assert.equal(ledger.getFreeze().frozen,true);
  ledger.recordReconciliation({intentId:"intent-b",observation:rejected("intent-b"),now:now+1000});
  assert.deepEqual(ledger.getFreeze(),{frozen:false,reason:null});
 }finally{db.close();}
});

test("schedules a null-deadline terminal position for immediate alarm recovery",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"ord-1",now});
  ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,
   accountSnapshotAt:now+1000,filledSize:"1",cumulativeFilledNotionalUsdt:20,
   remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   positionReconciled:true,protectionVerified:true,parentTerminal:true
  }});
  db.prepare("UPDATE okx_demo_execution_intents SET next_reconcile_at=NULL WHERE intent_id=?").run("intent-1");
  assert.equal(ledger.getNextReconciliationAt(),now);
  assert.equal(ledger.listReconciliationCandidates({now}).some(x=>x.intentId==="intent-1"),true);
 }finally{db.close();}
});

test("does not keep an alarm for a flat terminal intent without a freeze owner",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"ord-1",now});
  ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"REJECTED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,
   accountSnapshotAt:now+1000,filledSize:"0",cumulativeFilledNotionalUsdt:0,
   remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   positionReconciled:true,protectionVerified:false,parentTerminal:true
  }});
  assert.equal(ledger.getNextReconciliationAt(),null);
 }finally{db.close();}
});

test("keeps terminal filled positions under monitoring and freezes if protection later disappears",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"ord-1",now});
  const protectedFill={verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"1",cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   positionReconciled:true,protectionVerified:true,parentTerminal:true};
  const first=ledger.recordReconciliation({intentId:"intent-1",observation:protectedFill,now:now+1000});
  assert.equal(first.state,S.FILLED);
  assert.equal(first.reservedNotionalUsdt,0);
  const due=ledger.listReconciliationCandidates({now:now+6000});
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
  const unprotected={...protectedFill,observedAt:now+7000,exchangeOrderUpdatedAt:now+7000,accountSnapshotAt:now+7000,protectionVerified:false};
  const second=ledger.recordReconciliation({intentId:"intent-1",observation:unprotected,now:now+7000});
  assert.equal(second.state,S.PROTECTION_FAILED);
  assert.equal(second.scopeFrozen,true);
  assert.equal(ledger.getFreeze().frozen,true);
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
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,openPositions:[]},policy,now});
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

test("restart freeze-owner backfill excludes never-submitted pending and rejected intents",async()=>{
 const {db,ledger,authority,storage}=fixture();
 try {
  const pending=await prepared(ledger,{intentId:"pending",instrumentId:"BTC-USDT-SWAP",clientOrderId:"cl-pending",algoClientOrderId:"algo-pending"});
  const rejected=await prepared(ledger,{intentId:"rejected",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-rejected",algoClientOrderId:"algo-rejected"});
  ledger.rejectIntent({intentId:"rejected",fingerprint:rejected.result.fingerprint,
   confirmationPhrase:"REJECT rejected",reviewer:"reviewer",authority,now});
  const submitted=await prepared(ledger,{intentId:"submitted",instrumentId:"SOL-USDT-SWAP",clientOrderId:"cl-submitted",algoClientOrderId:"algo-submitted"});
  ledger.approveIntent({intentId:"submitted",fingerprint:submitted.result.fingerprint,
   confirmationPhrase:"APPROVE submitted",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"submitted",fingerprint:submitted.result.fingerprint,
   reconciledState:{observedAt:now,openPositions:[]},policy,now});
  ledger.recordSubmissionOutcome({intentId:"submitted",outcome:"UNKNOWN",now});
  ledger.freezeScope({intentId:"submitted",reason:"MONITOR_FAILED",now});
  db.prepare("INSERT INTO okx_demo_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)")
   .run("demo-account-scope-1","pending","LEGACY_SCOPE_FREEZE",now);
  db.prepare("INSERT INTO okx_demo_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)")
   .run("demo-account-scope-1","rejected","LEGACY_SCOPE_FREEZE",now);
  const restarted=new OkxDemoExecutionLedger({storage},{scopeId:"demo-account-scope-1",
   cryptoProvider:globalThis.crypto,clock:()=>now,approvalAuthority:authority});
  assert.equal(restarted.getFreeze().frozen,true);
  const owners=db.prepare("SELECT intent_id FROM okx_demo_execution_freeze_owners WHERE scope_id=? ORDER BY intent_id")
   .all("demo-account-scope-1").map(row=>row.intent_id);
  assert.deepEqual(owners,["submitted"]);
 } finally {db.close();}
});



test("Durable Object history-gap recovery is scoped, reviewer-approved, atomic, idempotent and attested",async()=>{
 const {db,ledger,authority,storage}=fixture();
 let clock=now;
 ledger.clock=()=>clock;
 try{
  const streamKey="okx_demo_fills:BTC-USDT-SWAP";
  ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:"100",complete:true,
   committedAt:now,baselineHighWaterBillId:"100"});
  ledger.beginIncrementalRefresh(streamKey,now+1);
  const gapRecords=[
   {billId:"110",instType:"SWAP",instId:"BTC-USDT-SWAP"},
   {billId:"105",instType:"SWAP",instId:"BTC-USDT-SWAP"}
  ];
  const makeEvent=billId=>({eventId:"okx_demo_fills:BTC-USDT-SWAP:"+billId,
   source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:"+billId,
   occurredAt:now+2,pnlUsdt:1,details:{instrumentId:"BTC-USDT-SWAP"}});
  ledger.commitIncrementalPnlRefreshPage({streamKey,records:gapRecords,
   events:gapRecords.map(row=>makeEvent(row.billId)),cursorBillId:"105",
   status:"HISTORY_GAP",committedAt:now+2});
  const state=ledger.getIncrementalRefreshState(streamKey);
  assert.equal(state.status,"HISTORY_GAP");
  const ticketInput={authority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:"a".repeat(64),expectedState:state,
   approvalIdempotencyKey:"recovery-approval-key-0001",
   createdAt:now+3,expiresAt:now+60000};
  const otherScopeLedger=new OkxDemoExecutionLedger({storage},{scopeId:"different-demo-scope",
   cryptoProvider:globalThis.crypto,clock:()=>now+3,approvalAuthority:authority,
   recoveryAccountScope:"different-account-scope"});
  assert.throws(()=>otherScopeLedger.createHistoryRecoveryApprovalTicket({
   ...ticketInput,ticketId:"cross-scope-recovery-ticket-01"
  }),/RECOVERY_GAP_STATE_CHANGED/);
  assert.throws(()=>ledger.createHistoryRecoveryApprovalTicket({...ticketInput,authority:{}}),
   /RECOVERY_SERVICE_AUTHORITY_REQUIRED/);
  clock=now+3;
  assert.deepEqual(ledger.createHistoryRecoveryApprovalTicket(ticketInput),
   {ticketId:"recovery-ticket-0001",duplicate:false});
  assert.deepEqual(ledger.createHistoryRecoveryApprovalTicket(ticketInput),
   {ticketId:"recovery-ticket-0001",duplicate:true});
  const principal={subject:"reviewer-google-subject",roles:["reviewer"]};
  clock=now+4;
  assert.throws(()=>ledger.approveHistoryRecoveryTicket({...ticketInput,
   principal:{subject:principal.subject,roles:[]},confirmationPhrase:"RECOVER DEMO HISTORY GAP",
   approvedAt:now+4}),/RECOVERY_REVIEWER_APPROVAL_REQUIRED/);
  assert.deepEqual(ledger.approveHistoryRecoveryTicket({...ticketInput,principal,
   confirmationPhrase:"RECOVER DEMO HISTORY GAP",approvedAt:now+4}),
   {ticketId:"recovery-ticket-0001",approved:true,duplicate:false});
  assert.deepEqual(ledger.approveHistoryRecoveryTicket({...ticketInput,principal,
   confirmationPhrase:"RECOVER DEMO HISTORY GAP",approvedAt:now+4}),
   {ticketId:"recovery-ticket-0001",approved:true,duplicate:true});
  const recoveredRecords=[
   ...gapRecords,
   {billId:"103",instType:"SWAP",instId:"BTC-USDT-SWAP"}
  ];
  const recoveredEvents=recoveredRecords.map(row=>makeEvent(row.billId));
  const commitInput={authority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:"a".repeat(64),approvalIdempotencyKey:"recovery-approval-key-0001",
   principal,expectedState:state,records:recoveredRecords,events:recoveredEvents,
   accountScope:"demo-account-scope-1",evidenceSha256:"b".repeat(64),
   attestationId:"recovery-attestation-0001",fromBillIdExclusive:"100",
   toBillIdInclusive:"110",committedAt:now+5};
  clock=now+5;
  const committed=ledger.commitApprovedHistoryRecovery(commitInput);
  assert.equal(committed.status,"COMPLETE");
  assert.equal(committed.duplicate,false);
  assert.equal(committed.recoveredRows,1);
  assert.equal(ledger.getIncrementalRefreshState(streamKey).status,"COMPLETE");
  assert.equal(ledger.getIncrementalRefreshState(streamKey).lastSuccessfulHighWaterBillId,"110");
  assert.equal(ledger.getHistoryRecoveryApprovalTicket("recovery-ticket-0001").consumedAt,now+5);
  assert.equal(ledger.getHistoryRecoveryAttestationByIdempotencyKey("recovery-approval-key-0001").recoveredRows,1);
  const replay=ledger.commitApprovedHistoryRecovery(commitInput);
  assert.equal(replay.duplicate,true);
  assert.equal(replay.recoveredRows,1);
  assert.throws(()=>ledger.commitApprovedHistoryRecovery({...commitInput,evidenceSha256:"c".repeat(64)}),
   /RECOVERY_IDEMPOTENCY_COLLISION/);
  assert.throws(()=>db.prepare("UPDATE demo_history_recovery_approval_audit SET actor='tamper' WHERE scope_id=?")
   .run("demo-account-scope-1"),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM demo_history_recovery_attestations WHERE scope_id=?")
   .run("demo-account-scope-1"),/immutable/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_history_recovery_approval_audit WHERE scope_id=?")
   .get("demo-account-scope-1").n,3);
 }finally{db.close();}
});

test("Durable Object history recovery rejects stale state, cross-scope attestation and account-bills stream",async()=>{
 const {db,ledger,authority}=fixture();
 let clock=now;
 ledger.clock=()=>clock;
 try{
  const streamKey="okx_demo_fills:BTC-USDT-SWAP";
  ledger.commitRealizedPnlImportPage({streamKey,events:[],cursorBillId:"100",complete:true,
   committedAt:now,baselineHighWaterBillId:"100"});
  ledger.beginIncrementalRefresh(streamKey,now+1);
  const record={billId:"110",instType:"SWAP",instId:"BTC-USDT-SWAP"};
  const event={eventId:"okx_demo_fills:BTC-USDT-SWAP:110",source:"okx_demo_fills",
   sourceRef:"BTC-USDT-SWAP:110",occurredAt:now+2,pnlUsdt:1,details:{instrumentId:"BTC-USDT-SWAP"}};
  ledger.commitIncrementalPnlRefreshPage({streamKey,records:[record],events:[event],
   cursorBillId:"110",status:"HISTORY_GAP",committedAt:now+2});
  const state=ledger.getIncrementalRefreshState(streamKey);
  clock=now+3;
  const ticket={authority,ticketId:"stale-recovery-ticket-01",payloadFingerprint:"d".repeat(64),
   expectedState:state,approvalIdempotencyKey:"stale-recovery-approval-01",
   createdAt:now+3,expiresAt:now+60000};
  ledger.createHistoryRecoveryApprovalTicket(ticket);
  assert.throws(()=>ledger.createHistoryRecoveryApprovalTicket({...ticket,
   ticketId:"account-bills-ticket-01",
   expectedState:{...state,streamKey:"okx_demo_account_bills:USDT"}}),
   /INVALID_HISTORY_RECOVERY_STATE/);
  clock=now+4;
  const principal={subject:"reviewer",roles:["reviewer"]};
  ledger.approveHistoryRecoveryTicket({...ticket,principal,
   confirmationPhrase:"RECOVER DEMO HISTORY GAP",approvedAt:now+4});
  clock=now+5;
  assert.throws(()=>ledger.commitApprovedHistoryRecovery({authority,ticketId:ticket.ticketId,
   payloadFingerprint:ticket.payloadFingerprint,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   principal,expectedState:state,records:[record],events:[event],
   accountScope:"different-account-scope",evidenceSha256:"e".repeat(64),
   attestationId:"wrong-scope-attestation-01",fromBillIdExclusive:"100",
   toBillIdInclusive:"110",committedAt:now+5}),/INVALID_HISTORY_RECOVERY_COMMIT/);
  db.prepare("UPDATE okx_demo_incremental_refresh_state SET updated_at=? WHERE scope_id=? AND stream_key=?")
   .run(now+9,"demo-account-scope-1",streamKey);
  clock=now+10;
  assert.throws(()=>ledger.commitApprovedHistoryRecovery({authority,ticketId:ticket.ticketId,
   payloadFingerprint:ticket.payloadFingerprint,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   principal,expectedState:state,records:[record],events:[event],
   accountScope:"demo-account-scope-1",evidenceSha256:"e".repeat(64),
   attestationId:"stale-attestation-0001",fromBillIdExclusive:"100",
   toBillIdInclusive:"110",committedAt:now+10}),/RECOVERY_GAP_STATE_CHANGED/);
  assert.equal(ledger.getHistoryRecoveryApprovalTicket(ticket.ticketId).consumedAt,null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_history_recovery_attestations WHERE scope_id=?")
   .get("demo-account-scope-1").n,0);
 }finally{db.close();}
});


test("Durable Object history recovery fails closed when trusted account scope is not configured",()=>{
 const {db,storage,authority}=fixture();
 const unconfigured=new OkxDemoExecutionLedger({storage},{
  scopeId:"demo-account-scope-1",cryptoProvider:globalThis.crypto,clock:()=>now,
  approvalAuthority:authority
 });
 try{
  assert.throws(()=>unconfigured.commitApprovedHistoryRecovery({
   authority,ticketId:"recovery-ticket-unconfigured-01",
   payloadFingerprint:"f".repeat(64),approvalIdempotencyKey:"recovery-key-unconfigured-01",
   principal:{subject:"reviewer",roles:["reviewer"]},
   expectedState:{},records:[{billId:"2"}],events:[],
   accountScope:"demo-account-scope-1",evidenceSha256:"e".repeat(64),
   attestationId:"recovery-attestation-unconfigured-01",
   fromBillIdExclusive:"1",toBillIdInclusive:"2",committedAt:now
  }),/INVALID_HISTORY_RECOVERY_COMMIT/);
 }finally{db.close();}
});
