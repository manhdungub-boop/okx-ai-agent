import test from "node:test";
import assert from "node:assert/strict";
import { validateOkxDemoAccountBillsArchive } from "../src/okx-demo-account-bills-history-archive.js";
import { validateOkxDemoAccountBillsArchive as validateWorkerArchive } from "../src/okx-demo-account-bills-history-archive-worker.js";
import { webcrypto } from "node:crypto";

const host = ["archive.okx.com"];
const csv = rows => new TextEncoder().encode([
  "billId,ts,type,subType,balChg,ccy",
  ...rows.map(row => [row.id,row.ts ?? "1719792000000",row.type ?? "2",row.subType ?? "1",row.balChg ?? "-0.1","USDT"].join(","))
].join("\n"));
const base = {
  mode:"demo",year:2024,quarter:"Q3",status:"finished",
  fileHref:"https://archive.okx.com/file.csv",allowedDownloadHosts:host,
  contentType:"text/csv"
};

test("validates archive CSV and produces deterministic integrity evidence without importing",()=>{
  const result=validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900"},{id:"899"}])});
  assert.equal(result.state,"VALIDATED");
  assert.equal(result.rowCount,2);
  assert.match(result.sha256,/^[a-f0-9]{64}$/);
  assert.equal(result.imported,false);
  assert.equal(result.complete,false);
  assert.equal(result.riskEngineEligible,false);
});

test("keeps asynchronous archive states non-importable",()=>{
  for (const [status,state] of [["ongoing","GENERATING"],["failed","FAILED"]]) {
    const result=validateOkxDemoAccountBillsArchive({...base,status});
    assert.equal(result.state,state);
    assert.equal(result.imported,false);
  }
});

test("rejects untrusted download hosts, non-HTTPS URLs and missing allowlists",()=>{
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900"}]),fileHref:"http://archive.okx.com/file.csv"}),/ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED/);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900"}]),fileHref:"https://evil.example/file.csv"}),/ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED/);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900"}]),allowedDownloadHosts:[]}),/ARCHIVE_DOWNLOAD_HOST_ALLOWLIST_REQUIRED/);
});

test("rejects duplicate IDs, ascending IDs, out-of-quarter rows and malformed CSV",()=>{
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900"},{id:"900"}])}),/ARCHIVE_DUPLICATE_BILL_ID/);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"899"},{id:"900"}])}),/ARCHIVE_NOT_NEWEST_FIRST/);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900",ts:"1727740800000"}])}),/ARCHIVE_BILL_OUTSIDE_QUARTER/);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:new TextEncoder().encode('billId,ts,type\n"broken')}),/ARCHIVE_CSV_SCHEMA_INVALID|ARCHIVE_CSV_UNCLOSED_QUOTE/);
});

test("rejects quotes in unquoted fields and characters after a closing quote", async () => {
  const malformed = [
    'billId,ts,type,subType,balChg,ccy\n900,1720000000000,2,1,-0.1"oops,USDT',
    'billId,ts,type,subType,balChg,ccy\n900,1720000000000,2,1,"-0.1"x,USDT'
  ];
  for (const value of malformed) {
    const fileBytes = new TextEncoder().encode(value);
    assert.throws(() => validateOkxDemoAccountBillsArchive({
      ...base, fileBytes
    }), /ARCHIVE_CSV_QUOTE_POSITION_INVALID|ARCHIVE_CSV_QUOTE_BOUNDARY_INVALID/);
    await assert.rejects(() => validateWorkerArchive({
      ...base, fileBytes, cryptoProvider: webcrypto
    }), /ARCHIVE_CSV_QUOTE_POSITION_INVALID|ARCHIVE_CSV_QUOTE_BOUNDARY_INVALID/);
  }
});

test("deduplicates exact overlap by bill ID and rejects conflicting overlap",()=>{
  const existing={"900":{billId:"900",ts:"1719792000000",type:"2",subType:"1",balChg:"-0.1",ccy:"USDT"}};
  const result=validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900"},{id:"899"}]),existingBillById:existing});
  assert.equal(result.novelRowCount,1);
  assert.equal(result.duplicateOverlapCount,1);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,fileBytes:csv([{id:"900",balChg:"-0.2"}]),existingBillById:existing}),/ARCHIVE_OVERLAP_BILL_CONFLICT/);
});

test("rejects unsupported and current/future quarters",()=>{
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,year:2020,fileBytes:csv([{id:"900"}])}),/INVALID_ARCHIVE_QUARTER/);
  const partialFirstQuarter=validateOkxDemoAccountBillsArchive({...base,year:2021,quarter:"Q1",fileBytes:new TextEncoder().encode("billId,ts,type,subType,balChg,ccy\n900,1612137600000,2,1,-0.1,USDT")});
  assert.equal(partialFirstQuarter.rowCount,1);
  const now=new Date(), year=now.getUTCFullYear(), q="Q"+(Math.floor(now.getUTCMonth()/3)+1);
  assert.throws(()=>validateOkxDemoAccountBillsArchive({...base,year,quarter:q,fileBytes:csv([{id:"900"}])}),/CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE/);
});


test("Workers validator requires USDT rows before writing the USDT staging ledger", async () => {
  const bytes = new TextEncoder().encode("billId,ts,type,subType,balChg,ccy\n900,1720000000000,2,1,-0.1,BTC");
  await assert.rejects(() => validateWorkerArchive({
    ...base, fileBytes: bytes, cryptoProvider: webcrypto
  }), /ARCHIVE_BILL_RECORD_INVALID/);
  const valid = new TextEncoder().encode("billId,ts,type,subType,balChg,ccy\n900,1720000000000,2,1,-0.1,USDT");
  const result = await validateWorkerArchive({ ...base, fileBytes: valid, cryptoProvider: webcrypto });
  assert.equal(result.state, "VALIDATED");
  assert.equal(result.records[0].ccy, "USDT");
});


test("rejects archives above the 50000-row staging capacity", async () => {
  const oversizedRows = Array.from({ length: 50001 }, (_, index) => ({
    id: String(900000 - index)
  }));
  const fileBytes = csv(oversizedRows);
  assert.throws(() => validateOkxDemoAccountBillsArchive({
    ...base, fileBytes
  }), /ARCHIVE_ROW_COUNT_LIMIT_EXCEEDED/);
  await assert.rejects(() => validateWorkerArchive({
    ...base, fileBytes, cryptoProvider: webcrypto
  }), /ARCHIVE_ROW_COUNT_LIMIT_EXCEEDED/);
});
