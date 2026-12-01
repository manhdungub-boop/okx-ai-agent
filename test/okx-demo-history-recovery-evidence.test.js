import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { normalizeOkxDemoFill } from "../src/okx-demo-pnl-normalizer.js";
import { canonicalizeRecoveryManifest, validateHistoryRecoveryEvidence, prepareHistoryRecoveryApproval } from "../src/okx-demo-history-recovery-evidence.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const sourceId = "archive-vault-prod";
const accountScope = "demo-account-fingerprint-01";
const streamKey = "fills:BTC-USDT-SWAP";

function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const records = [
    { instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"102",tradeId:"t102",fillTime:"1799999999000",fillPnl:"0.1",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long" },
    { instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"101",tradeId:"t101",fillTime:"1799999998000",fillPnl:"0.2",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"short" }
  ];
  const evidenceBytes = Buffer.from(JSON.stringify(records), "utf8");
  const manifest = {
    schema_version:"okx-history-recovery-evidence/v1",
    environment:"demo",
    stream_key:streamKey,
    source:{source_id:sourceId,export_job_id:"export-2026-11-29-001",record_locator:"vault://exports/001.json"},
    account_scope:accountScope,
    exported_at:"2026-11-29T10:00:00Z",
    coverage:{from_bill_id_exclusive:"100",to_bill_id_inclusive:"102"},
    scope:{instrument:"BTC-USDT-SWAP",currency:"USDT"},
    row_count:records.length,
    ordering:"newest-first",
    bill_ids_sha256:hash(Buffer.from(JSON.stringify(records.map(row=>row.billId)))),
    evidence_sha256:hash(evidenceBytes),
    completeness_attestation:{issuer:"archive-operator",attestation_id:"attest-001",statement:"complete-interval-and-scope"}
  };
  const f = {
    manifest,evidenceBytes,
    trustedKeys:[{keyId:"archive-key-1",algorithm:"Ed25519",sourceId,publicKey:publicKey.export({type:"spki",format:"pem"})}],
    trustedSources:[{sourceId,issuer:"archive-operator",accountScope,streams:[streamKey]}],
    privateKey
  };
  resign(f);
  return f;
}

function resign(f) {
  const { signature, ...unsigned } = f.manifest;
  f.manifest.signature = {
    algorithm:"Ed25519",key_id:"archive-key-1",
    value:sign(null,Buffer.from(canonicalizeRecoveryManifest(unsigned),"utf8"),f.privateKey).toString("base64")
  };
}
function expectFailure(f, code) {
  assert.throws(()=>validateHistoryRecoveryEvidence(f),new RegExp(code));
}
function replaceRecords(f, records) {
  f.evidenceBytes=Buffer.from(JSON.stringify(records),"utf8");
  f.manifest.row_count=records.length;
  f.manifest.evidence_sha256=hash(f.evidenceBytes);
  f.manifest.bill_ids_sha256=hash(Buffer.from(JSON.stringify(records.map(row=>row.billId))));
  f.manifest.coverage.to_bill_id_inclusive=records[0]?.billId;
  resign(f);
}

test("accepts a signed Demo evidence package but never authorizes ledger recovery",()=>{
  const f=fixture();
  const result=validateHistoryRecoveryEvidence(f);
  assert.equal(result.valid,true);
  assert.equal(result.authorizedForRecovery,false);
  assert.equal(result.rowCount,2);
});

test("rejects live environment, unsupported stream, and mismatched scope",()=>{
  for (const [field,value,code] of [
    ["environment","live","RECOVERY_ENVIRONMENT_NOT_DEMO"],
    ["stream_key","positions:BTC-USDT-SWAP","RECOVERY_STREAM_UNSUPPORTED"],
    ["scope",{instrument:"ETH-USDT-SWAP",currency:"USDT"},"RECOVERY_SCOPE_MISMATCH"]
  ]) { const f=fixture();f.manifest[field]=value;resign(f);expectFailure(f,code); }
});

test("rejects malformed, regressing, or incorrectly bounded coverage",()=>{
  for (const [coverage,code] of [
    [{from_bill_id_exclusive:"102",to_bill_id_inclusive:"102"},"RECOVERY_COVERAGE_INVALID"],
    [{from_bill_id_exclusive:"100x",to_bill_id_inclusive:"102"},"RECOVERY_COVERAGE_INVALID"],
    [{from_bill_id_exclusive:"100",to_bill_id_inclusive:"103"},"RECOVERY_COVERAGE_UPPER_BOUND_MISMATCH"]
  ]) { const f=fixture();f.manifest.coverage=coverage;resign(f);expectFailure(f,code); }
});

test("rejects duplicate IDs and non-descending records",()=>{
  const duplicate=fixture();const duplicateRows=JSON.parse(duplicate.evidenceBytes.toString());
  duplicateRows[1].billId="102";replaceRecords(duplicate,duplicateRows);
  expectFailure(duplicate,"RECOVERY_DUPLICATE_BILL_ID");

  const ascending=fixture();const ascendingRows=JSON.parse(ascending.evidenceBytes.toString()).reverse();
  replaceRecords(ascending,ascendingRows);expectFailure(ascending,"RECOVERY_ORDER_INVALID");
});


test("rejects UTF-8 BOM before parsing signed recovery evidence",()=>{
 const f=fixture();
 f.evidenceBytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),f.evidenceBytes]);
 f.manifest.evidence_sha256=hash(f.evidenceBytes);
 resign(f);
 expectFailure(f,"RECOVERY_EVIDENCE_BOM_NOT_ALLOWED");
});

test("rejects row count, evidence bytes, and bill ID digest tampering",()=>{
  const a=fixture();a.manifest.row_count=9;resign(a);expectFailure(a,"RECOVERY_ROW_COUNT_MISMATCH");
  const b=fixture();b.evidenceBytes=Buffer.from(b.evidenceBytes.toString()+" ");expectFailure(b,"RECOVERY_EVIDENCE_DIGEST_MISMATCH");
  const c=fixture();c.manifest.bill_ids_sha256="0".repeat(64);resign(c);expectFailure(c,"RECOVERY_BILL_IDS_DIGEST_MISMATCH");
});

test("rejects untrusted source, wrong key, and altered signed metadata",()=>{
  const a=fixture();a.trustedSources=[];expectFailure(a,"RECOVERY_SOURCE_NOT_TRUSTED");
  const b=fixture();b.trustedKeys=[];expectFailure(b,"RECOVERY_SIGNING_KEY_NOT_TRUSTED");
  const c=fixture();c.manifest.account_scope="another-account";c.trustedSources[0].accountScope="another-account";expectFailure(c,"RECOVERY_SIGNATURE_INVALID");
});

test("rejects malformed payload records and missing signature",()=>{
  const f=fixture();const rows=JSON.parse(f.evidenceBytes.toString());rows[0].instId="ETH-USDT-SWAP";
  replaceRecords(f,rows);expectFailure(f,"RECOVERY_FILL_RECORD_INVALID");
  const g=fixture();delete g.manifest.signature;expectFailure(g,"RECOVERY_SIGNATURE_METADATA_INVALID");
});

test("rejects unsupported signature algorithms and modified signature bytes",()=>{
  const a=fixture();a.manifest.signature.algorithm="none";expectFailure(a,"RECOVERY_SIGNATURE_METADATA_INVALID");
  const b=fixture();b.manifest.signature.value=Buffer.from("not a signature").toString("base64");expectFailure(b,"RECOVERY_SIGNATURE_INVALID");
});

test("rejects malformed numeric amounts in Demo evidence rows",()=>{
  const f=fixture();const rows=JSON.parse(f.evidenceBytes.toString());rows[0].fee="NaN";
  replaceRecords(f,rows);expectFailure(f,"RECOVERY_FILL_RECORD_INVALID");
});

test("accepts funding evidence while preserving every traversed type-8 bill",()=>{
  const f=fixture();
  const rows=[
    {instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"202",type:"8",subType:"8",ccy:"USDT",mgnMode:"isolated",ts:"1799999999000",balChg:"0",pnl:"0"},
    {instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"201",type:"8",subType:"173",ccy:"USDT",mgnMode:"isolated",ts:"1799999998000",balChg:"-0.1",pnl:"-0.1"}
  ];
  f.manifest.stream_key="funding:BTC-USDT-SWAP";
  f.trustedSources[0].streams.push("funding:BTC-USDT-SWAP");
  f.manifest.coverage={from_bill_id_exclusive:"200",to_bill_id_inclusive:"202"};
  replaceRecords(f,rows);
  const result=validateHistoryRecoveryEvidence(f);
  assert.equal(result.valid,true);
  assert.equal(result.rowCount,2);
  assert.equal(result.streamKey,"funding:BTC-USDT-SWAP");
});

test("accepts independent USDT account-bills evidence",()=>{
  const f=fixture();
  const rows=[
    {billId:"302",ccy:"USDT",ts:"1799999999000",type:"1",subType:"2",balChg:"-2.5"},
    {billId:"301",ccy:"USDT",ts:"1799999998000",type:"1",subType:"3",balChg:"2.5"}
  ];
  f.manifest.stream_key="account-bills:USDT";
  f.trustedSources[0].streams.push("account-bills:USDT");
  f.manifest.scope={instrument:null,currency:"USDT"};
  f.manifest.coverage={from_bill_id_exclusive:"300",to_bill_id_inclusive:"302"};
  replaceRecords(f,rows);
  const result=validateHistoryRecoveryEvidence(f);
  assert.equal(result.valid,true);
  assert.equal(result.streamKey,"account-bills:USDT");
});

test("supports trusted RSA-SHA256 keys without algorithm substitution",()=>{
  const f=fixture();
  const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  const {signature,...unsigned}=f.manifest;
  f.manifest.signature={
    algorithm:"RSA-SHA256",
    key_id:"archive-rsa-1",
    value:sign("RSA-SHA256",Buffer.from(canonicalizeRecoveryManifest(unsigned),"utf8"),privateKey).toString("base64")
  };
  f.trustedKeys=[{keyId:"archive-rsa-1",algorithm:"RSA-SHA256",sourceId,publicKey:publicKey.export({type:"spki",format:"pem"})}];
  assert.equal(validateHistoryRecoveryEvidence(f).valid,true);
});

test("canonical JSON rejects values that JSON cannot represent faithfully",()=>{
  const cyclic={};cyclic.self=cyclic;
  const sparse=[];sparse.length=1;
  const withUndefined={value:undefined};
  const withBigInt={value:1n};
  const withDate={value:new Date("2026-11-29T00:00:00Z")};
  for(const value of [cyclic,sparse,withUndefined,withBigInt,withDate]) {
    assert.throws(()=>canonicalizeRecoveryManifest(value),/RECOVERY_MANIFEST_NON_JSON_VALUE/);
  }
});

test("rejects impossible RFC3339 calendar timestamps even when Date.parse normalizes them",()=>{
  const f=fixture();
  f.manifest.exported_at="2026-02-30T10:00:00Z";
  resign(f);
  expectFailure(f,"RECOVERY_EXPORT_TIMESTAMP_INVALID");
  const g=fixture();
  g.manifest.exported_at="2026-11-29T25:00:00Z";
  resign(g);
  expectFailure(g,"RECOVERY_EXPORT_TIMESTAMP_INVALID");
});


const gapState = overrides => ({
  streamKey:"okx_demo_fills:BTC-USDT-SWAP",
  lastSuccessfulHighWaterBillId:"100",
  targetHighWaterBillId:"100",
  inProgressAfterBillId:"102",
  cycleMaxBillId:"102",
  cycleStartedAt:1000,
  updatedAt:1100,
  pagesCommitted:1,
  rowsCommitted:2,
  status:"HISTORY_GAP",
  ...overrides
});

test("binds signed evidence to the exact persisted Demo HISTORY_GAP state",()=>{
  const f=fixture();
  const input={...f,expectedAccountScope:accountScope,refreshState:gapState()};
  const result=prepareHistoryRecoveryApproval(input);
  assert.equal(result.approvalRequired,true);
  assert.equal(result.authorizedForRecovery,false);
  assert.equal(result.validation.valid,true);
  assert.deepEqual(result.approvalPayload,{
    purpose:"okx-demo-history-gap-recovery",
    environment:"demo",
    accountScope,
    streamKey:"okx_demo_fills:BTC-USDT-SWAP",
    lastSuccessfulHighWaterBillId:"100",
    targetHighWaterBillId:"100",
    inProgressAfterBillId:"102",
    cycleMaxBillId:"102",
    cycleStartedAt:1000,
    stateUpdatedAt:1100,
    pagesCommitted:1,
    rowsCommitted:2,
    fromBillIdExclusive:"100",
    toBillIdInclusive:"102",
    evidenceSha256:f.manifest.evidence_sha256,
    billIdsSha256:f.manifest.bill_ids_sha256,
    rowCount:2,
    sourceId,
    attestationId:"attest-001"
  });
  assert.deepEqual(
    prepareHistoryRecoveryApproval(input).approvalPayload,
    result.approvalPayload
  );
});

test("rejects recovery evidence for a different configured account scope",()=>{
  const f=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:"other-demo-account",refreshState:gapState()
  }),/RECOVERY_ACCOUNT_SCOPE_MISMATCH/);
});

test("rejects a persisted state belonging to a different stream",()=>{
  const f=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:accountScope,
    refreshState:gapState({streamKey:"okx_demo_fills:ETH-USDT-SWAP"})
  }),/RECOVERY_STREAM_STATE_MISMATCH/);
});

test("rejects RUNNING and COMPLETE streams instead of preparing approval",()=>{
  for(const status of ["RUNNING","COMPLETE"]){
    const f=fixture();
    assert.throws(()=>prepareHistoryRecoveryApproval({
      ...f,expectedAccountScope:accountScope,refreshState:gapState({status})
    }),/RECOVERY_GAP_STATE_REQUIRED/);
  }
});

test("requires the evidence lower bound and target to match the last successful watermark",()=>{
  const f=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:accountScope,
    refreshState:gapState({lastSuccessfulHighWaterBillId:"99"})
  }),/RECOVERY_LOWER_BOUND_MISMATCH/);
  const g=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...g,expectedAccountScope:accountScope,
    refreshState:gapState({targetHighWaterBillId:"99"})
  }),/RECOVERY_TARGET_HIGH_WATER_MISMATCH/);
});

test("rejects persisted cursors outside the observed recovery interval",()=>{
  const f=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:accountScope,
    refreshState:gapState({inProgressAfterBillId:"103"})
  }),/RECOVERY_GAP_CURSOR_MISMATCH/);
  const g=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...g,expectedAccountScope:accountScope,
    refreshState:gapState({inProgressAfterBillId:"100"})
  }),/RECOVERY_GAP_CURSOR_MISMATCH/);
});

test("maps account-bills evidence to the separate persisted USDT stream",()=>{
  const f=fixture();
  const rows=[
    {billId:"302",ccy:"USDT",ts:"1799999999000",type:"1",subType:"2",balChg:"-2.5"},
    {billId:"301",ccy:"USDT",ts:"1799999998000",type:"1",subType:"3",balChg:"2.5"}
  ];
  f.manifest.stream_key="account-bills:USDT";
  f.trustedSources[0].streams.push("account-bills:USDT");
  f.manifest.scope={instrument:null,currency:"USDT"};
  f.manifest.coverage={from_bill_id_exclusive:"300",to_bill_id_inclusive:"302"};
  replaceRecords(f,rows);
  const result=prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:accountScope,
    refreshState:{
      streamKey:"okx_demo_account_bills:USDT",
      lastSuccessfulHighWaterBillId:"300",
      targetHighWaterBillId:"300",
      inProgressAfterBillId:"302",
      cycleMaxBillId:"302",
      cycleStartedAt:1000,
      updatedAt:1100,
      pagesCommitted:1,
      rowsCommitted:2,
      status:"HISTORY_GAP"
    }
  });
  assert.equal(result.approvalPayload.streamKey,"okx_demo_account_bills:USDT");
  assert.equal(result.authorizedForRecovery,false);
});


test("binds the approval payload to a persisted refresh-state revision",()=>{
  const f=fixture();
  const state=gapState();
  state.updatedAt=undefined;
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:accountScope,refreshState:state
  }),/RECOVERY_GAP_STATE_REVISION_INVALID/);
  const g=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...g,expectedAccountScope:accountScope,
    refreshState:gapState({pagesCommitted:-1})
  }),/RECOVERY_GAP_STATE_REVISION_INVALID/);
});

test("rejects evidence whose upper bound differs from the persisted cycle maximum",()=>{
  const f=fixture();
  assert.throws(()=>prepareHistoryRecoveryApproval({
    ...f,expectedAccountScope:accountScope,
    refreshState:gapState({cycleMaxBillId:"101"})
  }),/RECOVERY_GAP_CYCLE_MAX_MISMATCH/);
});


test("prepares recovery approval from the real persisted SQLite HISTORY_GAP state",()=>{
  const f=fixture();
  const directory=mkdtempSync(join(tmpdir(),"okx-recovery-preflight-"));
  const filename=join(directory,"ledger.sqlite");
  const ledger=new SqliteStrategyLedger({filename});
  try {
    const stream="okx_demo_fills:BTC-USDT-SWAP";
    const baseline={
      instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"100",tradeId:"t100",
      fillTime:"1799999997000",fillPnl:"0.1",fee:"-0.01",feeCcy:"USDT",
      subType:"5",posSide:"long"
    };
    ledger.commitRealizedPnlImportPage({
      streamKey:stream,events:[normalizeOkxDemoFill(baseline)],
      cursorBillId:"100",complete:true,committedAt:1,baselineHighWaterBillId:"100"
    });
    ledger.beginIncrementalRefresh(stream,2);
    const missing=[
      {instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"102",tradeId:"t102",
       fillTime:"1799999999000",fillPnl:"0.1",fee:"-0.01",feeCcy:"USDT",
       subType:"5",posSide:"long"},
      {instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"101",tradeId:"t101",
       fillTime:"1799999998000",fillPnl:"0.2",fee:"-0.01",feeCcy:"USDT",
       subType:"5",posSide:"short"}
    ];
    ledger.commitIncrementalPnlRefreshPage({
      streamKey:stream,records:missing,events:missing.map(normalizeOkxDemoFill),
      cursorBillId:"101",status:"HISTORY_GAP",committedAt:3
    });
    const persistedState=ledger.getIncrementalRefreshState(stream);
    assert.deepEqual(persistedState,{
      streamKey:stream,
      lastSuccessfulHighWaterBillId:"100",
      targetHighWaterBillId:"100",
      inProgressAfterBillId:"101",
      cycleMaxBillId:"102",
      status:"HISTORY_GAP",
      cycleStartedAt:2,
      updatedAt:3,
      pagesCommitted:1,
      rowsCommitted:2
    });
    const prepared=prepareHistoryRecoveryApproval({
      ...f,expectedAccountScope:accountScope,refreshState:persistedState
    });
    assert.equal(prepared.approvalRequired,true);
    assert.equal(prepared.authorizedForRecovery,false);
    assert.equal(prepared.approvalPayload.inProgressAfterBillId,"101");
    assert.equal(prepared.approvalPayload.cycleMaxBillId,"102");
    assert.equal(prepared.approvalPayload.toBillIdInclusive,"102");
    assert.equal(ledger.getIncrementalRefreshState(stream).status,"HISTORY_GAP");
    assert.equal(ledger.getIncrementalRefreshAudit(stream).length,1);
    assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,3);
  } finally {
    ledger.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
