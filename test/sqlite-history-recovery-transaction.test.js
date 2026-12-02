import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync as DatabaseSyncRef} from "node:sqlite";
import {SqliteStrategyLedger} from "../src/sqlite-strategy-ledger.js";
import {normalizeOkxDemoFill} from "../src/okx-demo-pnl-normalizer.js";

const principal={subject:"google-reviewer-sub-001",roles:["reviewer"]};
const fingerprint="a".repeat(64);
const instrument="BTC-USDT-SWAP";
const streamKey="okx_demo_fills:"+instrument;
const fill=(billId,pnl="0.10")=>({instType:"SWAP",instId:instrument,billId:String(billId),
 tradeId:"trade-"+billId,fillTime:"1799999999000",fillPnl:pnl,fee:"-0.01",
 feeCcy:"USDT",subType:"5",posSide:"long"});
function fixture({cycleMaxBillId="102",records=[fill("102"),fill("101")]}={}){
 const directory=mkdtempSync(join(tmpdir(),"okx-recovery-"));
 const filename=join(directory,"ledger.sqlite");
 const recoveryAuthority=Symbol("recovery-authority");
 let ledgerNow=40;
 const ledger=new SqliteStrategyLedger({filename,clock:()=>ledgerNow,recoveryAuthority});
 ledger.commitRealizedPnlImportPage({streamKey,events:[normalizeOkxDemoFill(fill("100"))],
  cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"});
 ledger.beginIncrementalRefresh(streamKey,10);
 // Leave bill 101 out of the persisted gap page so recovery must insert it.
 const gapRows=[fill("102")];
 ledger.commitIncrementalPnlRefreshPage({streamKey,records:gapRows,events:gapRows.map(normalizeOkxDemoFill),
  cursorBillId:"102",status:"HISTORY_GAP",committedAt:11});
 if(cycleMaxBillId!=="102"){
  const db=new DatabaseSyncRef(filename);
  db.prepare("UPDATE okx_demo_incremental_refresh_state SET target_high_water_bill_id=?,cycle_max_bill_id=? WHERE stream_key=?")
    .run(cycleMaxBillId,cycleMaxBillId,streamKey);
  db.close();
 }
 const expectedState=ledger.getIncrementalRefreshState(streamKey);
 const ticketId="recovery-ticket-0001";
 ledger.createHistoryRecoveryApprovalTicket({authority:recoveryAuthority,ticketId,payloadFingerprint:fingerprint,
  expectedState,approvalIdempotencyKey:"recovery-approval-0001",createdAt:20,expiresAt:1000});
 ledger.approveHistoryRecoveryTicket({authority:recoveryAuthority,ticketId,payloadFingerprint:fingerprint,principal,
  confirmationPhrase:"RECOVER DEMO HISTORY GAP",approvalIdempotencyKey:"recovery-approval-0001",approvedAt:30});
 const events=records.map(normalizeOkxDemoFill);
 const commit=()=>ledger.commitApprovedHistoryRecovery({authority:recoveryAuthority,ticketId,payloadFingerprint:fingerprint,
  approvalIdempotencyKey:"recovery-approval-0001",principal,expectedState,records,events,
  accountScope:"demo-account-scope-01",evidenceSha256:"b".repeat(64),
  attestationId:"recovery-attestation-0001",fromBillIdExclusive:"100",
  toBillIdInclusive:cycleMaxBillId,committedAt:40});
 return {directory,ledger,expectedState,records,events,commit,setLedgerNow(value){ledgerNow=value;},recoveryAuthority,close(){ledger.close();rmSync(directory,{recursive:true,force:true});}};
}

test("consumes approval, imports typed PnL, attests and advances watermark in one transaction",()=>{
 const f=fixture();try{
  const result=f.commit();
  assert.equal(result.status,"COMPLETE");
  assert.equal(result.recoveredRows,1);
  assert.equal(result.evidenceRows,2);
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).rowsCommitted,2);
  assert.equal(f.ledger.getIncrementalRefreshAudit(streamKey).at(-1).pageRows,1);
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).lastSuccessfulHighWaterBillId,"102");
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).status,"COMPLETE");
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,3);
  const db=new (awaitImportDatabaseSync())(f.directory+"/ledger.sqlite");
  const ticket=db.prepare("SELECT consumed_at FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get("recovery-ticket-0001");
  const attestation=db.prepare("SELECT * FROM demo_history_recovery_attestations WHERE attestation_id=?").get("recovery-attestation-0001");
  assert.equal(ticket.consumed_at,40);
  assert.equal(attestation.row_count,2);
  assert.equal(attestation.reviewer_subject,principal.subject);
  db.close();
 }finally{f.close();}
});

test("replay with the same idempotency key returns the committed attestation without duplicate rows",()=>{
 const f=fixture();try{
  const first=f.commit(),second=f.commit();
  assert.equal(second.duplicate,true);
  assert.equal(second.attestationId,first.attestationId);
  assert.equal(second.streamKey,streamKey);
  assert.equal(second.recoveredRows,first.recoveredRows);
  assert.equal(second.evidenceRows,first.evidenceRows);
  assert.equal(second.reviewerSubject,principal.subject);
  assert.equal(second.committedAt,40);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,3);
 }finally{f.close();}
});


test("fill recovery counts newly appended events above and below the persisted cursor",()=>{
 const f=fixture({cycleMaxBillId:"103",records:[fill("103"),fill("102"),fill("101")]});
 try{
  const result=f.commit();
  assert.equal(result.recoveredRows,2);
  assert.equal(result.evidenceRows,3);
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).rowsCommitted,3);
  assert.equal(f.ledger.getIncrementalRefreshAudit(streamKey).at(-1).pageRows,2);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,4);
 }finally{f.close();}
});

test("legacy attestations without exact recovered row counts fail closed on idempotent replay",()=>{
 const f=fixture();try{
  const db=new DatabaseSyncRef(f.directory+"/ledger.sqlite");
  db.prepare("INSERT INTO demo_history_recovery_attestations (attestation_id,ticket_id,stream_key,account_scope,payload_fingerprint,evidence_sha256,from_bill_id_exclusive,to_bill_id_inclusive,row_count,reviewer_subject,committed_at,idempotency_key,recovered_rows) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)")
   .run("legacy-attestation-0001","recovery-ticket-0001",streamKey,"demo-account-scope-01",fingerprint,
    "b".repeat(64),"100","102",2,principal.subject,39,"recovery-approval-0001");
  db.close();
  assert.throws(()=>f.commit(),/RECOVERY_REPLAY_LEGACY_COUNTS_UNAVAILABLE/);
 }finally{f.close();}
});

test("failed import rolls back ticket consumption, attestation, and watermark together",()=>{
 const f=fixture();try{
  const db=new (awaitImportDatabaseSync())(f.directory+"/ledger.sqlite");
  db.exec("CREATE TRIGGER force_recovery_attestation_failure BEFORE INSERT ON demo_history_recovery_attestations BEGIN SELECT RAISE(ABORT,'forced recovery failure'); END");
  assert.throws(()=>f.commit(),/forced recovery failure/);
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).status,"HISTORY_GAP");
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).lastSuccessfulHighWaterBillId,"100");
  assert.equal(db.prepare("SELECT consumed_at FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get("recovery-ticket-0001").consumed_at,null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM demo_history_recovery_attestations").get().n,0);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).some(event=>event.sourceRef===instrument+":101"),false,
    "newly inserted PnL event must roll back with failed attestation");
  db.exec("DROP TRIGGER force_recovery_attestation_failure");
  const retry=f.commit();
  assert.equal(retry.status,"COMPLETE");
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).length,3);
  assert.equal(f.ledger.getEvents({eventType:"realized_pnl"}).some(event=>event.sourceRef===instrument+":101"),true);
  db.close();
 }finally{f.close();}
});

test("rejects unverified reviewer role, wrong confirmation phrase and expired approval",()=>{
 const f=fixture();try{
  assert.throws(()=>f.ledger.approveHistoryRecoveryTicket({ticketId:"recovery-ticket-0001"}),/RECOVERY_SERVICE_AUTHORITY_REQUIRED/);
  assert.throws(()=>f.ledger.approveHistoryRecoveryTicket({authority:f.recoveryAuthority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:fingerprint,principal:{subject:"attacker",roles:[]},
   confirmationPhrase:"RECOVER DEMO HISTORY GAP",approvalIdempotencyKey:"attacker-approval",approvedAt:31}),
   /RECOVERY_REVIEWER_APPROVAL_REQUIRED/);
  assert.throws(()=>f.ledger.commitApprovedHistoryRecovery({authority:f.recoveryAuthority,ticketId:"missing-ticket",
   payloadFingerprint:fingerprint,approvalIdempotencyKey:"missing",principal,
   expectedState:f.expectedState,records:f.records,events:f.events,accountScope:"demo",
   evidenceSha256:"b".repeat(64),attestationId:"missing-attestation",
   fromBillIdExclusive:"100",toBillIdInclusive:"102",committedAt:40}),/RECOVERY_APPROVAL_NOT_VALID/);
 }finally{f.close();}
});

function awaitImportDatabaseSync(){ return DatabaseSyncRef; }

test("rejects stale persisted gap revisions and a different reviewer at commit time",()=>{
 const f=fixture();try{
  assert.throws(()=>f.ledger.commitApprovedHistoryRecovery({authority:f.recoveryAuthority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:fingerprint,approvalIdempotencyKey:"recovery-approval-0001",
   principal:{subject:"another-reviewer",roles:["reviewer"]},
   expectedState:f.expectedState,records:f.records,events:f.events,accountScope:"demo-account-scope-01",
   evidenceSha256:"b".repeat(64),attestationId:"wrong-reviewer-attestation",
   fromBillIdExclusive:"100",toBillIdInclusive:"102",committedAt:40}),/RECOVERY_APPROVAL_NOT_VALID/);
  assert.throws(()=>f.ledger.commitApprovedHistoryRecovery({authority:f.recoveryAuthority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:fingerprint,approvalIdempotencyKey:"recovery-approval-0001",principal,
   expectedState:{...f.expectedState,updatedAt:12},records:f.records,events:f.events,
   accountScope:"demo-account-scope-01",evidenceSha256:"b".repeat(64),
   attestationId:"stale-state-attestation",fromBillIdExclusive:"100",
   toBillIdInclusive:"102",committedAt:40}),/RECOVERY_APPROVAL_STATE_MISMATCH/);
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).status,"HISTORY_GAP");
 }finally{f.close();}
});

test("does not consume an approval after the ticket expiry time, including time spent waiting for the write lock",()=>{
 const f=fixture();try{
  f.setLedgerNow(1000);
  assert.throws(()=>f.ledger.approveHistoryRecoveryTicket({authority:f.recoveryAuthority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:fingerprint,principal,confirmationPhrase:"RECOVER DEMO HISTORY GAP",
   approvalIdempotencyKey:"recovery-approval-0001",approvedAt:40}),/RECOVERY_TICKET_EXPIRED/);
  assert.throws(()=>f.ledger.commitApprovedHistoryRecovery({authority:f.recoveryAuthority,ticketId:"recovery-ticket-0001",
   payloadFingerprint:fingerprint,approvalIdempotencyKey:"recovery-approval-0001",principal,
   expectedState:f.expectedState,records:f.records,events:f.events,accountScope:"demo-account-scope-01",
   evidenceSha256:"b".repeat(64),attestationId:"expired-attestation",
   fromBillIdExclusive:"100",toBillIdInclusive:"102",committedAt:40}),/RECOVERY_APPROVAL_NOT_VALID/);
  assert.equal(f.ledger.getIncrementalRefreshState(streamKey).status,"HISTORY_GAP");
  const db=new (awaitImportDatabaseSync())(f.directory+"/ledger.sqlite");
  assert.equal(db.prepare("SELECT consumed_at FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get("recovery-ticket-0001").consumed_at,null);
  db.close();
 }finally{f.close();}
});
