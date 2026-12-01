import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {SqliteStrategyLedger} from "../src/sqlite-strategy-ledger.js";
import {normalizeOkxDemoFill} from "../src/okx-demo-pnl-normalizer.js";
import {canonicalizeRecoveryManifest} from "../src/okx-demo-history-recovery-evidence.js";
import {createOkxDemoHistoryRecoveryService} from "../src/okx-demo-history-recovery-service.js";

const hash=value=>createHash("sha256").update(value).digest("hex");
const instrument="BTC-USDT-SWAP",streamKey="fills:BTC-USDT-SWAP";
const accountScope="demo-account-fingerprint-01";
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const records=[
 {instType:"SWAP",instId:instrument,billId:"102",tradeId:"t102",fillTime:"1799999999000",fillPnl:"0.1",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long"},
 {instType:"SWAP",instId:instrument,billId:"101",tradeId:"t101",fillTime:"1799999998000",fillPnl:"0.2",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"short"}
];
const evidenceBytes=Buffer.from(JSON.stringify(records));
const sourceId="trusted-archive-01";
const trustedKeys=[{keyId:"archive-key-1",algorithm:"Ed25519",sourceId,publicKey:publicKey.export({type:"spki",format:"pem"})}];
const trustedSources=[{sourceId,issuer:"archive-operator",accountScope,streams:[streamKey]}];
const manifest={
 schema_version:"okx-history-recovery-evidence/v1",environment:"demo",stream_key:streamKey,
 source:{source_id:sourceId,export_job_id:"export-001",record_locator:"vault://exports/001"},
 account_scope:accountScope,exported_at:"2026-11-29T10:00:00Z",
 coverage:{from_bill_id_exclusive:"100",to_bill_id_inclusive:"102"},
 scope:{instrument,currency:"USDT"},row_count:records.length,ordering:"newest-first",
 bill_ids_sha256:hash(Buffer.from(JSON.stringify(records.map(row=>row.billId)))),
 evidence_sha256:hash(evidenceBytes),
 completeness_attestation:{issuer:"archive-operator",attestation_id:"attest-001",statement:"complete-interval-and-scope"}
};
const {signature,...unsigned}=manifest;
manifest.signature={algorithm:"Ed25519",key_id:"archive-key-1",
 value:sign(null,Buffer.from(canonicalizeRecoveryManifest(unsigned),"utf8"),privateKey).toString("base64")};
function fixture({onAuthenticate=()=>{}}={}){
 const directory=mkdtempSync(join(tmpdir(),"okx-recovery-service-"));
 const filename=join(directory,"ledger.sqlite");
 const recoveryAuthority=Symbol("recovery-authority");
 const ledger=new SqliteStrategyLedger({filename,clock:()=>40,recoveryAuthority});
 const base={...records[0],billId:"100",tradeId:"t100"};
 ledger.commitRealizedPnlImportPage({streamKey:"okx_demo_fills:"+instrument,
  events:[normalizeOkxDemoFill(base)],cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
 ledger.beginIncrementalRefresh("okx_demo_fills:"+instrument,10);
 const gapRows=records;
 ledger.commitIncrementalPnlRefreshPage({streamKey:"okx_demo_fills:"+instrument,records:gapRows,
  events:gapRows.map(normalizeOkxDemoFill),cursorBillId:"101",status:"HISTORY_GAP",committedAt:11});
 let authCalls=0;
 const service=createOkxDemoHistoryRecoveryService({ledger,recoveryAuthority,
  authenticatePrincipal:async request=>{authCalls++;onAuthenticate(request);return request==="valid-reviewer"||request==="mutate-on-auth"?{subject:"reviewer-sub",roles:["reviewer"]}:null;},
  trustedKeys,trustedSources,expectedAccountScope:accountScope,clock:()=>20});
 return {directory,ledger,service,recoveryAuthority,get authCalls(){return authCalls;},close(){ledger.close();rmSync(directory,{recursive:true,force:true});}};
}

test("service prepares evidence-bound ticket, requires verified reviewer, then commits recovery",async()=>{
 const f=fixture();try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  assert.equal(ticket.approvalRequired,true);
  assert.equal(ticket.authorizedForRecovery,false);
  await assert.rejects(()=>f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,
   request:"attacker",confirmationPhrase:"RECOVER DEMO HISTORY GAP"}),/RECOVERY_REVIEWER_AUTHENTICATION_REQUIRED/);
  await assert.rejects(()=>f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:"attacker-selected-key-0001",manifest,evidenceBytes,
   request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"}),/RECOVERY_APPROVAL_KEY_MISMATCH/);
  await f.service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  const result=await f.service.recover({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer"});
  assert.equal(result.status,"COMPLETE");
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:"+instrument).lastSuccessfulHighWaterBillId,"102");
  const replay=await f.service.recover({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer"});
  assert.equal(replay.status,"COMPLETE");
  assert.equal(replay.duplicate,true);
  assert.equal(replay.attestationId,result.attestationId);
  assert.equal(replay.recoveredRows,result.recoveredRows);
  assert.equal(replay.evidenceRows,result.evidenceRows);
  assert.equal(f.authCalls,5,"replay must authenticate reviewer again after rejected approval attempt");
  await assert.rejects(()=>f.service.recover({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,
   evidenceBytes:Buffer.from(evidenceBytes.toString()+" "),request:"valid-reviewer"}),
   /RECOVERY_EVIDENCE_DIGEST_MISMATCH|RECOVERY_IDEMPOTENCY_COLLISION/);
 }finally{f.close();}
});

test("concurrent exact recovery retry returns persisted receipt after the gap closes",async()=>{
 const f=fixture();try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  await f.service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  const first=await f.service.recover({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  const original=f.ledger.getHistoryRecoveryAttestationByIdempotencyKey.bind(f.ledger);
  let calls=0;
  f.ledger.getHistoryRecoveryAttestationByIdempotencyKey=(key)=>{
   calls++;
   return calls===1?null:original(key);
  };
  const retry=await f.service.recover({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  assert.equal(calls,2);
  assert.equal(retry.duplicate,true);
  assert.equal(retry.attestationId,first.attestationId);
 }finally{f.close();}
});

test("persisted recovery replay rejects a ticket whose approval idempotency key differs",async()=>{
 const f=fixture();try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  await f.service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  await f.service.recover({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  const original=f.ledger.getHistoryRecoveryApprovalTicket.bind(f.ledger);
  f.ledger.getHistoryRecoveryApprovalTicket=key=>({
   ...original(key),approvalIdempotencyKey:"different-approval-key"
  });
  await assert.rejects(()=>f.service.recover({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer"}),
   /RECOVERY_IDEMPOTENCY_COLLISION/);
 }finally{f.close();}
});

test("exact approval replay remains available for a second approved ticket after another ticket closes the gap",async()=>{
 const f=fixture();try{
  const first=f.service.prepare({manifest,evidenceBytes});
  const second=f.service.prepare({manifest,evidenceBytes});
  for(const ticket of [first,second]) await f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  await f.service.recover({ticketId:first.ticketId,approvalIdempotencyKey:first.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  const replay=await f.service.approve({ticketId:second.ticketId,approvalIdempotencyKey:second.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  assert.equal(replay.duplicate,true);
  assert.equal(replay.approved,true);
 }finally{f.close();}
});

test("exact approval replay uses persisted ticket evidence when live gap state is unavailable",async()=>{
 const f=fixture();try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  const first=await f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  assert.equal(first.duplicate,false);
  f.ledger.getIncrementalRefreshState=()=>{throw new Error("RECOVERY_STATE_UNAVAILABLE");};
  const replay=await f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  assert.deepEqual(replay,{ticketId:ticket.ticketId,approved:true,duplicate:true});
 }finally{f.close();}
});

test("approved ticket replay rejects a mismatched persisted key before live state lookup",async()=>{
 const f=fixture();try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  await f.service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  const original=f.ledger.getHistoryRecoveryApprovalTicket.bind(f.ledger);
  f.ledger.getHistoryRecoveryApprovalTicket=key=>({
   ...original(key),approvalIdempotencyKey:"different-persisted-key"
  });
  f.ledger.getIncrementalRefreshState=()=>{throw new Error("RECOVERY_STATE_UNAVAILABLE");};
  await assert.rejects(()=>f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"}),/RECOVERY_APPROVAL_REPLAY_NOT_ALLOWED/);
 }finally{f.close();}
});

test("approval replay rejects a ticket whose persisted approval key differs",async()=>{
 const f=fixture();try{
  const first=f.service.prepare({manifest,evidenceBytes});
  const second=f.service.prepare({manifest,evidenceBytes});
  for(const ticket of [first,second]) await f.service.approve({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  await f.service.recover({ticketId:first.ticketId,approvalIdempotencyKey:first.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  const original=f.ledger.getHistoryRecoveryApprovalTicket.bind(f.ledger);
  f.ledger.getHistoryRecoveryApprovalTicket=key=>{
   const ticket=original(key);
   return key===second.ticketId?{...ticket,approvalIdempotencyKey:"different-approval-key"}:ticket;
  };
  await assert.rejects(()=>f.service.approve({ticketId:second.ticketId,
   approvalIdempotencyKey:second.approvalIdempotencyKey,manifest,evidenceBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"}),/RECOVERY_IDEMPOTENCY_COLLISION/);
 }finally{f.close();}
});

test("recover uses a private evidence snapshot across reviewer authentication",async()=>{
 let mutableManifest=structuredClone(manifest);
 let mutableBytes=Buffer.from(evidenceBytes);
 const f=fixture({onAuthenticate:request=>{
  if(request==="mutate-on-auth"){
   mutableManifest.coverage.to_bill_id_inclusive="101";
   mutableBytes.fill(0);
  }
 }});
 try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  await f.service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  const result=await f.service.recover({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest:mutableManifest,
   evidenceBytes:mutableBytes,request:"mutate-on-auth"});
  assert.equal(result.status,"COMPLETE");
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:"+instrument).lastSuccessfulHighWaterBillId,"102");
 }finally{f.close();}
});

test("service rejects BOM-prefixed signed evidence before preparing approval",()=>{
 const f=fixture();try{
  const bomEvidence=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),evidenceBytes]);
  const unsigned={...manifest,evidence_sha256:hash(bomEvidence)};
  delete unsigned.signature;
  const bomManifest={...unsigned,signature:{algorithm:"Ed25519",key_id:"archive-key-1",
   value:sign(null,Buffer.from(canonicalizeRecoveryManifest(unsigned),"utf8"),privateKey).toString("base64")}};
  assert.throws(()=>f.service.prepare({manifest:bomManifest,evidenceBytes:bomEvidence}),
   /RECOVERY_EVIDENCE_BOM_NOT_ALLOWED/);
 }finally{f.close();}
});
test("service rejects missing trusted archive configuration and altered evidence",()=>{
 const f=fixture();try{
  assert.throws(()=>createOkxDemoHistoryRecoveryService({ledger:f.ledger,recoveryAuthority:f.recoveryAuthority,
   authenticatePrincipal:async()=>({subject:"reviewer",roles:["reviewer"]}),
   trustedKeys:[],trustedSources,expectedAccountScope:accountScope}),/RECOVERY_TRUST_CONFIGURATION_REQUIRED/);
  const changed=Buffer.from(evidenceBytes.toString()+" ");
  assert.throws(()=>f.service.prepare({manifest,evidenceBytes:changed}),/RECOVERY_EVIDENCE_DIGEST_MISMATCH/);
 }finally{f.close();}
});

test("service recovers raw account bills without converting them into realized PnL",async()=>{
 const directory=mkdtempSync(join(tmpdir(),"okx-account-bill-recovery-"));
 const filename=join(directory,"ledger.sqlite");
 const recoveryAuthority=Symbol("account-bills-recovery-authority");
 const ledger=new SqliteStrategyLedger({filename,clock:()=>40,recoveryAuthority});
 try{
  const bills=[
   {billId:"102",ccy:"USDT",ts:"1799999999000",type:"1",subType:"2",balChg:"-2.5"},
   {billId:"101",ccy:"USDT",ts:"1799999998000",type:"1",subType:"3",balChg:"2.5"}
  ];
  const base={billId:"100",ccy:"USDT",ts:"1799999997000",type:"1",subType:"1",balChg:"0"};
  ledger.commitAccountBillsImportPage({records:[base],cursorBillId:"100",complete:true,committedAt:1});
  ledger.beginIncrementalRefresh("okx_demo_account_bills:USDT",10);
  ledger.commitIncrementalAccountBillsPage({streamKey:"okx_demo_account_bills:USDT",
   records:bills,cursorBillId:"101",status:"HISTORY_GAP",committedAt:11});
  const archiveBytes=Buffer.from(JSON.stringify(bills));
  const archiveManifest={
   schema_version:"okx-history-recovery-evidence/v1",environment:"demo",stream_key:"account-bills:USDT",
   source:{source_id:sourceId,export_job_id:"account-bills-export-001",record_locator:"vault://exports/account-bills-001"},
   account_scope:accountScope,exported_at:"2026-11-29T10:00:00Z",
   coverage:{from_bill_id_exclusive:"100",to_bill_id_inclusive:"102"},
   scope:{instrument:null,currency:"USDT"},row_count:bills.length,ordering:"newest-first",
   bill_ids_sha256:hash(Buffer.from(JSON.stringify(bills.map(row=>row.billId)))),
   evidence_sha256:hash(archiveBytes),
   completeness_attestation:{issuer:"archive-operator",attestation_id:"account-bills-attest-001",statement:"complete-interval-and-scope"}
  };
  const {signature:oldSignature,...unsignedManifest}=archiveManifest;
  archiveManifest.signature={algorithm:"Ed25519",key_id:"archive-key-1",
   value:sign(null,Buffer.from(canonicalizeRecoveryManifest(unsignedManifest),"utf8"),privateKey).toString("base64")};
  const service=createOkxDemoHistoryRecoveryService({ledger,recoveryAuthority,
   authenticatePrincipal:async request=>request==="valid-reviewer"?{subject:"reviewer-sub",roles:["reviewer"]}:null,
   trustedKeys,trustedSources:[{sourceId,issuer:"archive-operator",accountScope,streams:["account-bills:USDT"]}],
   expectedAccountScope:accountScope,clock:()=>20});
  const ticket=service.prepare({manifest:archiveManifest,evidenceBytes:archiveBytes});
  await service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest:archiveManifest,evidenceBytes:archiveBytes,request:"valid-reviewer",
   confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  const result=await service.recover({ticketId:ticket.ticketId,
   approvalIdempotencyKey:ticket.approvalIdempotencyKey,manifest:archiveManifest,
   evidenceBytes:archiveBytes,request:"valid-reviewer"});
  assert.equal(result.status,"COMPLETE");
  assert.deepEqual(ledger.getAccountBills().map(row=>row.billId).sort(),["100","101","102"]);
  assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,0);
 }finally{
  ledger.close();
  rmSync(directory,{recursive:true,force:true});
 }
});

test("ledger rejects ticket issuance and approval after the exact history gap has closed",async()=>{
 const f=fixture();
 try{
  const first=f.service.prepare({manifest,evidenceBytes});
  const staleState=f.ledger.getIncrementalRefreshState("okx_demo_fills:"+instrument);
  const secondTicketId="recovery-ticket-stale-0002";
  const secondApprovalKey="recovery-approval-stale-0002";
  f.ledger.createHistoryRecoveryApprovalTicket({
   authority:f.recoveryAuthority,ticketId:secondTicketId,
   payloadFingerprint:first.payloadFingerprint,expectedState:staleState,
   approvalIdempotencyKey:secondApprovalKey,createdAt:20,expiresAt:300020
  });
  await f.service.approve({ticketId:first.ticketId,
   approvalIdempotencyKey:first.approvalIdempotencyKey,manifest,evidenceBytes,
   request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  await f.service.recover({ticketId:first.ticketId,
   approvalIdempotencyKey:first.approvalIdempotencyKey,manifest,evidenceBytes,
   request:"valid-reviewer"});
  assert.equal(f.ledger.getIncrementalRefreshState("okx_demo_fills:"+instrument).status,"COMPLETE");
  assert.throws(()=>f.ledger.createHistoryRecoveryApprovalTicket({
   authority:f.recoveryAuthority,ticketId:"recovery-ticket-stale-0003",
   payloadFingerprint:first.payloadFingerprint,expectedState:staleState,
   approvalIdempotencyKey:"recovery-approval-stale-0003",createdAt:20,expiresAt:300020
  }),/RECOVERY_GAP_STATE_CHANGED/);
  assert.throws(()=>f.ledger.approveHistoryRecoveryTicket({
   authority:f.recoveryAuthority,ticketId:secondTicketId,
   payloadFingerprint:first.payloadFingerprint,
   principal:{subject:"reviewer-sub",roles:["reviewer"]},
   confirmationPhrase:"RECOVER DEMO HISTORY GAP",
   approvalIdempotencyKey:secondApprovalKey,approvedAt:21
  }),/RECOVERY_GAP_STATE_CHANGED/);
 }finally{f.close();}
});

test("concurrent exact recovery retry returns persisted receipt after a non-gap preparation error",async()=>{
 const f=fixture();try{
  const ticket=f.service.prepare({manifest,evidenceBytes});
  await f.service.approve({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer",confirmationPhrase:"RECOVER DEMO HISTORY GAP"});
  const first=await f.service.recover({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  const originalAttestation=f.ledger.getHistoryRecoveryAttestationByIdempotencyKey.bind(f.ledger);
  let reads=0;
  f.ledger.getHistoryRecoveryAttestationByIdempotencyKey=(key)=>{
   reads++;
   return reads===1?null:originalAttestation(key);
  };
  f.ledger.getIncrementalRefreshState=()=>{throw new Error("RECOVERY_STATE_UNAVAILABLE");};
  const retry=await f.service.recover({ticketId:ticket.ticketId,approvalIdempotencyKey:ticket.approvalIdempotencyKey,
   manifest,evidenceBytes,request:"valid-reviewer"});
  assert.equal(reads,2);
  assert.equal(retry.duplicate,true);
  assert.equal(retry.attestationId,first.attestationId);
 }finally{f.close();}
});
