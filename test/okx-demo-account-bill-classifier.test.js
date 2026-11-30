import test from "node:test";
import assert from "node:assert/strict";
import { classifyOkxDemoAccountBills, classifyPersistedOkxDemoAccountBills } from "../src/okx-demo-account-bill-classifier.js";

const tagged=data=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
const row=(billId,type,subType,balChg="1")=>({
 ccy:"USDT",billId:String(billId),ts:"1799999999000",
 type:String(type),subType:String(subType),balChg:String(balChg)
});
const catalog=tagged([
 {type:"1",typeDesc:"Transfer",subTypeDetails:[
  {subType:"11",subTypeDesc:"Transfer in"},{subType:"12",subTypeDesc:"Transfer out"}]},
 {type:"2",typeDesc:"Trade",subTypeDetails:[
  {subType:"1",subTypeDesc:"Buy"},{subType:"5",subTypeDesc:"Close long"},
  {subType:"204",subTypeDesc:"Block trade buy"},{subType:"205",subTypeDesc:"Block trade sell"},
  {subType:"206",subTypeDesc:"Block trade open long"},{subType:"207",subTypeDesc:"Block trade open short"},
  {subType:"208",subTypeDesc:"Block trade close long"},{subType:"209",subTypeDesc:"Block trade close short"}]},
 {type:"5",typeDesc:"Liquidation",subTypeDetails:[
  {subType:"104",subTypeDesc:"Liquidation long"}]},
 {type:"6",typeDesc:"Margin transfer",subTypeDetails:[
  {subType:"160",subTypeDesc:"Manual margin increase"},
  {subType:"161",subTypeDesc:"Manual margin decrease"},
  {subType:"162",subTypeDesc:"Auto margin increase"}]},
 {type:"8",typeDesc:"Funding fee",subTypeDetails:[
  {subType:"173",subTypeDesc:"Funding fee expense"},
  {subType:"174",subTypeDesc:"Funding fee income"}]},
 {type:"9",typeDesc:"ADL",subTypeDetails:[
  {subType:"125",subTypeDesc:"ADL close long"}]}
]);
const run=data=>classifyOkxDemoAccountBills({
 mode:"demo",accountBills:tagged(data),subtypeCatalog:catalog
});

test("classifies transfers and margin movements as non-PnL cash movements",()=>{
 const result=run([row("100",1,11,10),row("99",1,12,-5),row("98",6,160,2)]);
 assert.equal(result.status,"CLASSIFIED_WITH_NO_PNL_IMPORT");
 assert.equal(result.realizedPnlEmitted,false);
 assert.equal(result.riskEngineEligible,false);
 assert.deepEqual(result.items.map(x=>x.classification),[
  "TRANSFER_NON_PNL","TRANSFER_NON_PNL","MARGIN_MOVEMENT_NON_PNL"
 ]);
 assert.ok(result.items.every(x=>x.pnlTreatment==="EXCLUDE_FROM_TRADING_PNL"));
});

test("marks funding and trade bills for source de-duplication rather than importing PnL",()=>{
 const result=run([row("100",8,173,-0.1),row("99",2,5,1)]);
 assert.equal(result.status,"REVIEW_REQUIRED");
 assert.deepEqual(result.items.map(x=>x.classification),[
  "FUNDING_FEE_REQUIRES_DEDUPLICATION","TRADE_BILL_REQUIRES_FILL_RECONCILIATION"
 ]);
 assert.ok(result.items.every(x=>x.pnlTreatment==="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION"));
});

test("keeps liquidation, ADL and unrecognized subtype pairs review-required",()=>{
 const result=run([row("100",5,104,-2),row("99",9,125,-1),row("98",1,999,1)]);
 assert.equal(result.status,"REVIEW_REQUIRED");
 assert.equal(result.reviewCount,3);
 assert.equal(result.items[0].classification,"LIQUIDATION_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION");
 assert.equal(result.items[1].classification,"ADL_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION");
 assert.equal(result.items[2].classification,"REVIEW_REQUIRED");
});

test("fails closed for untrusted inputs, missing catalog entries and duplicate bill IDs",()=>{
 assert.throws(()=>classifyOkxDemoAccountBills({
  mode:"live",accountBills:tagged([]),subtypeCatalog:catalog
 }),/DEMO_MODE_REQUIRED/);
 assert.throws(()=>classifyOkxDemoAccountBills({
  mode:"demo",accountBills:{data:[]},subtypeCatalog:catalog
 }),/UNTRUSTED_ACCOUNT_BILLS/);
 assert.throws(()=>classifyOkxDemoAccountBills({
  mode:"demo",accountBills:tagged([]),subtypeCatalog:{data:[]}
 }),/UNTRUSTED_BILL_SUBTYPE_CATALOG/);
 assert.throws(()=>run([row("100",1,11),row("100",1,11)]),/ACCOUNT_BILLS_DUPLICATE_BILL/);
});

test("does not classify a familiar numeric code if live catalog descriptions disagree",()=>{
 const altered=tagged([{type:"1",typeDesc:"Other",subTypeDetails:[
  {subType:"11",subTypeDesc:"Something else"}]}]);
 const result=classifyOkxDemoAccountBills({
  mode:"demo",accountBills:tagged([row("100",1,11)]),subtypeCatalog:altered
 });
 assert.equal(result.items[0].classification,"REVIEW_REQUIRED");
 assert.equal(result.items[0].pnlTreatment,"UNKNOWN_REQUIRES_REVIEW");
});


test("classifies the durable raw ledger and preserves incomplete-history status",()=>{
 const records=[row("100",1,11,"3")];
 const ledger={
  getAccountBills:()=>records.map(raw=>({raw})),
  getAccountBillsCheckpoint:()=>({
   cursorBillId:"100",complete:false,pagesCommitted:1,rowsCommitted:1,updatedAt:10
  })
 };
 const result=classifyPersistedOkxDemoAccountBills({
  mode:"demo",ledger,subtypeCatalog:catalog
 });
 assert.equal(result.total,1);
 assert.equal(result.items[0].classification,"TRANSFER_NON_PNL");
 assert.equal(result.historyComplete,false);
 assert.equal(result.historyScope,"OKX_ACCOUNT_BILLS_ARCHIVE_LAST_3_MONTHS");
 assert.equal(result.completenessScope,"PAGINATION_COMPLETE_WITHIN_EXCHANGE_ENDPOINT_RETENTION_ONLY");
 assert.equal(result.status,"HISTORY_INCOMPLETE");
 assert.equal(result.riskEngineEligible,false);
});


test("classifies all documented block-trade subtypes for fill reconciliation without importing PnL",()=>{
 const subtypes=["204","205","206","207","208","209"];
 const result=run(subtypes.map((subtype,index)=>row(String(200+index),2,subtype,index-2)));
 assert.deepEqual(result.items.map(item=>item.classification),Array(6).fill("TRADE_BILL_REQUIRES_FILL_RECONCILIATION"));
 assert.ok(result.items.every(item=>item.pnlTreatment==="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION"));
 assert.equal(result.realizedPnlEmitted,false);
 assert.equal(result.riskEngineEligible,false);
 assert.equal(result.status,"REVIEW_REQUIRED");
});

test("keeps an undocumented block-trade subtype in the review queue",()=>{
 const result=run([row("299",2,210)]);
 assert.equal(result.items[0].classification,"REVIEW_REQUIRED");
 assert.equal(result.items[0].pnlTreatment,"UNKNOWN_REQUIRES_REVIEW");
 assert.equal(result.riskEngineEligible,false);
});


test("surfaces negative fees and positive rebates as fill-reconciliation evidence without double counting",()=>{
 const result=run([
  {...row("301",2,1,"-0.4"),fee:"-0.4",pnl:"-0.4",interest:"0"},
  {...row("302",2,2,"0.2"),fee:"0.2",pnl:"0.2",interest:""}
 ]);
 assert.equal(result.componentReviewCount,2);
 assert.equal(result.reviewCount,4);
 assert.equal(result.items[0].feeAmountUsdt,-0.4);
 assert.equal(result.items[0].pnlAmountUsdt,-0.4);
 assert.deepEqual(result.items.map(x=>x.accountingComponents[0].kind),["FEE","REBATE"]);
 assert.ok(result.items.every(x=>x.accountingComponents[0].status==="REQUIRES_FILL_FEE_RECONCILIATION"));
 assert.equal(result.realizedPnlEmitted,false);
 assert.equal(result.riskEngineEligible,false);
});

test("surfaces interest separately and never infers it from pnl or balance change",()=>{
 const result=run([{...row("303",1,11,"-0.03"),fee:"0",pnl:"0",interest:"-0.03"}]);
 assert.equal(result.componentReviewCount,1);
 assert.equal(result.items[0].accountingComponents[0].component,"INTEREST");
 assert.equal(result.items[0].accountingComponents[0].amountUsdt,-0.03);
 assert.equal(result.items[0].pnlAmountUsdt,0);
 assert.equal(result.status,"REVIEW_REQUIRED");
 assert.equal(result.riskEngineEligible,false);
});

test("rejects malformed optional fee, pnl and interest amounts",()=>{
 for(const field of ["fee","pnl","interest"]){
  assert.throws(()=>run([{...row("304",2,1),[field]:"not-a-number"}]),
   new RegExp("ACCOUNT_BILL_"+field.toUpperCase()+"_INVALID"));
 }
});
