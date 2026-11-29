import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { validateHistoryRecoveryEvidence } from "../src/okx-demo-history-recovery-evidence.js";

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
  const unsigned = JSON.stringify(Object.fromEntries(Object.entries(manifest).sort(([a],[b])=>a.localeCompare(b))));
  // The production canonicalizer sorts recursively; this fixture contains only scalar/object leaves.
  const canonical = JSON.stringify(manifest, Object.keys(manifest).sort());
  const canonicalPayload = Buffer.from(canonical, "utf8");
  manifest.signature = {algorithm:"Ed25519",key_id:"archive-key-1",value:sign(null,canonicalPayload,privateKey).toString("base64")};
  return {
    manifest,evidenceBytes,
    trustedKeys:[{keyId:"archive-key-1",algorithm:"Ed25519",sourceId,publicKey:publicKey.export({type:"spki",format:"pem"})}],
    trustedSources:[{sourceId,issuer:"archive-operator",accountScope,streams:[streamKey]}],
    privateKey
  };
}

function resign(f) {
  const { signature, ...unsigned } = f.manifest;
  const { privateKey } = f;
  const canonical = JSON.stringify(unsigned, Object.keys(unsigned).sort());
  f.manifest.signature.value = sign(null,Buffer.from(canonical),privateKey).toString("base64");
}
function expectFailure(f, code) {
  assert.throws(()=>validateHistoryRecoveryEvidence(f),new RegExp(code));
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
  for (const rows of [
    [fixture().evidenceBytes, "RECOVERY_DUPLICATE_BILL_ID"],
    [Buffer.from(JSON.stringify([fixture().manifest,fixture().manifest])), "RECOVERY_FILL_RECORD_INVALID"]
  ]) {
    const f=fixture();
    const records=JSON.parse(f.evidenceBytes.toString());
    if(rows[1]==="RECOVERY_DUPLICATE_BILL_ID")records[1].billId="102";
    f.evidenceBytes=Buffer.from(JSON.stringify(records));f.manifest.row_count=records.length;
    f.manifest.evidence_sha256=hash(f.evidenceBytes);
    f.manifest.bill_ids_sha256=hash(Buffer.from(JSON.stringify(records.map(x=>x.billId))));
    resign(f);expectFailure(f,rows[1]);
  }
  const f=fixture();const records=JSON.parse(f.evidenceBytes.toString());records.reverse();
  f.evidenceBytes=Buffer.from(JSON.stringify(records));f.manifest.evidence_sha256=hash(f.evidenceBytes);
  f.manifest.bill_ids_sha256=hash(Buffer.from(JSON.stringify(records.map(x=>x.billId))));
  resign(f);expectFailure(f,"RECOVERY_ORDER_INVALID");
});

test("rejects row count, evidence bytes, and bill ID digest tampering",()=>{
  const a=fixture();a.manifest.row_count=9;resign(a);expectFailure(a,"RECOVERY_ROW_COUNT_MISMATCH");
  const b=fixture();b.evidenceBytes=Buffer.from(b.evidenceBytes.toString()+" ");expectFailure(b,"RECOVERY_EVIDENCE_DIGEST_MISMATCH");
  const c=fixture();c.manifest.bill_ids_sha256="0".repeat(64);resign(c);expectFailure(c,"RECOVERY_BILL_IDS_DIGEST_MISMATCH");
});

test("rejects untrusted source, wrong key, and altered signed metadata",()=>{
  const a=fixture();a.trustedSources=[];expectFailure(a,"RECOVERY_SOURCE_NOT_TRUSTED");
  const b=fixture();b.trustedKeys=[];expectFailure(b,"RECOVERY_SIGNING_KEY_NOT_TRUSTED");
  const c=fixture();c.manifest.account_scope="another-account";expectFailure(c,"RECOVERY_SIGNATURE_INVALID");
});

test("rejects malformed payload records and missing signature",()=>{
  const f=fixture();const rows=JSON.parse(f.evidenceBytes.toString());rows[0].instId="ETH-USDT-SWAP";
  f.evidenceBytes=Buffer.from(JSON.stringify(rows));f.manifest.evidence_sha256=hash(f.evidenceBytes);
  f.manifest.bill_ids_sha256=hash(Buffer.from(JSON.stringify(rows.map(x=>x.billId))));
  resign(f);expectFailure(f,"RECOVERY_FILL_RECORD_INVALID");
  const g=fixture();delete g.manifest.signature;expectFailure(g,"RECOVERY_SIGNATURE_METADATA_INVALID");
});

test("rejects unsupported signature algorithms and modified signature bytes",()=>{
  const a=fixture();a.manifest.signature.algorithm="none";expectFailure(a,"RECOVERY_SIGNATURE_METADATA_INVALID");
  const b=fixture();b.manifest.signature.value=Buffer.from("not a signature").toString("base64");expectFailure(b,"RECOVERY_SIGNATURE_INVALID");
});
