const SOURCE="OKX_DEMO_PRIVATE_REST";
function fail(code){throw new Error(code);}
function isText(v){return typeof v==="string"&&v.trim().length>0;}
function optionalAmount(value,field){
 if(value===undefined||value===null||value==="")return null;
 if(typeof value!=="string"||! /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)||
    !Number.isFinite(Number(value)))fail("ACCOUNT_BILL_"+field.toUpperCase()+"_INVALID");
 return Number(value);
}


/**
 * Conservative classifier for account-level bills.
 * Only maps categories whose semantics are explicitly recognized; every other
 * subtype remains review-required. It never calculates or emits realized PnL.
 */
export function classifyOkxDemoAccountBills({mode,accountBills,subtypeCatalog}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!accountBills||accountBills.source!==SOURCE||accountBills.mode!=="demo"||
    accountBills.readOnly!==true||!Array.isArray(accountBills.data))fail("UNTRUSTED_ACCOUNT_BILLS");
 if(!subtypeCatalog||subtypeCatalog.source!==SOURCE||subtypeCatalog.mode!=="demo"||
    subtypeCatalog.readOnly!==true||!Array.isArray(subtypeCatalog.data))fail("UNTRUSTED_BILL_SUBTYPE_CATALOG");

 const catalog=new Map();
 for(const typeRow of subtypeCatalog.data){
  if(!typeRow||! /^\d+$/.test(typeRow.type??"")||!isText(typeRow.typeDesc)||
     !Array.isArray(typeRow.subTypeDetails)||catalog.has(typeRow.type))fail("BILL_SUBTYPE_CATALOG_INVALID");
  const subs=new Map();
  for(const sub of typeRow.subTypeDetails){
   if(!sub||! /^\d+$/.test(sub.subType??"")||typeof sub.subTypeDesc!=="string"||subs.has(sub.subType)){
    fail("BILL_SUBTYPE_CATALOG_INVALID");
   }
   subs.set(sub.subType,sub.subTypeDesc);
  }
  catalog.set(typeRow.type,{description:typeRow.typeDesc,subtypes:subs});
 }

 const seen=new Set();
 const items=accountBills.data.map(row=>{
  if(!row||row.ccy!=="USDT"||! /^\d{1,24}$/.test(row.billId??"")||
     ! /^\d{13}$/.test(row.ts??"")||! /^\d+$/.test(row.type??"")||
     ! /^\d+$/.test(row.subType??"")||!isText(row.balChg)||
     !Number.isFinite(Number(row.balChg)))fail("ACCOUNT_BILL_RECORD_INVALID");
  const feeAmount=optionalAmount(row.fee,"fee");
  const pnlAmount=optionalAmount(row.pnl,"pnl");
  const interestAmount=optionalAmount(row.interest,"interest");
  if(seen.has(row.billId))fail("ACCOUNT_BILLS_DUPLICATE_BILL");
  seen.add(row.billId);
  const type=catalog.get(row.type);
  const subtypeDescription=type?.subtypes.get(row.subType);
  const typeDescription=type?.description;
  let classification="REVIEW_REQUIRED";
  let pnlTreatment="UNKNOWN_REQUIRES_REVIEW";
  let reason="No verified classification rule exists for this type/subtype.";
  if(!type||subtypeDescription===undefined){
   reason="The current OKX subtype catalog does not contain this type/subtype pair.";
  } else if(row.type==="1"&&["11","12"].includes(row.subType)&&
            /transfer/i.test(typeDescription)&&/transfer/i.test(subtypeDescription)){
   classification="TRANSFER_NON_PNL";
   pnlTreatment="EXCLUDE_FROM_TRADING_PNL";
   reason="Account transfer changes cash balance but is not trading profit or loss.";
  } else if(row.type==="6"&&["160","161","162"].includes(row.subType)&&
            /margin/i.test(typeDescription)&&/margin/i.test(subtypeDescription)){
   classification="MARGIN_MOVEMENT_NON_PNL";
   pnlTreatment="EXCLUDE_FROM_TRADING_PNL";
   reason="Margin allocation movement is not itself realized trading profit or loss.";
  } else if(row.type==="8"&&["173","174"].includes(row.subType)&&
            /funding/i.test(typeDescription)&&/funding/i.test(subtypeDescription)){
   classification="FUNDING_FEE_REQUIRES_DEDUPLICATION";
   pnlTreatment="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION";
   reason="Funding may overlap the dedicated funding-bills import; reconcile by source reference before accounting.";
  } else if(row.type==="2"&&["1","2","3","4","5","6","204","205","206","207","208","209"].includes(row.subType)&&
            /trade/i.test(typeDescription)){
   classification="TRADE_BILL_REQUIRES_FILL_RECONCILIATION";
   pnlTreatment="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION";
   reason="Trade bills may overlap fills and position-history accounting; do not count as a separate PnL stream.";
  } else if(/liquidat/i.test(typeDescription+" "+subtypeDescription)){
   classification="LIQUIDATION_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION";
   pnlTreatment="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION";
   reason="Liquidation-related bill requires fill source-reference matching and independent position-history liquidation-penalty review.";
  } else if(/\bADL\b|auto.?deleverag/i.test(typeDescription+" "+subtypeDescription)){
   classification="ADL_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION";
   pnlTreatment="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION";
   reason="ADL-related bill requires fill source-reference matching and independent position-history ADL event review.";
  }
  return Object.freeze({
   billId:row.billId,occurredAt:Number(row.ts),type:row.type,subType:row.subType,
   typeDescription:typeDescription??null,subTypeDescription:subtypeDescription??null,
   balanceChangeUsdt:Number(row.balChg),
   accountingComponents:Object.freeze([
    ...(feeAmount!==null&&feeAmount!==0?[Object.freeze({
     component:"TRADING_FEE_OR_REBATE",kind:feeAmount>0?"REBATE":"FEE",
     amountUsdt:feeAmount,status:"REQUIRES_FILL_FEE_RECONCILIATION",
     reason:"OKX fee is negative when charged and positive when rebated; reconcile with fill/order fee fields before accounting."
    })]:[]),
    ...(interestAmount!==null&&interestAmount!==0?[Object.freeze({
     component:"INTEREST",amountUsdt:interestAmount,
     status:"REQUIRES_BALANCE_FLOW_RECONCILIATION",
     reason:"Interest is a separate account-bill component and must not be inferred from trading PnL."
    })]:[])
   ]),
   feeAmountUsdt:feeAmount,pnlAmountUsdt:pnlAmount,interestAmountUsdt:interestAmount,
   classification,pnlTreatment,reason
  });
 });
 const counts={};
 for(const item of items)counts[item.classification]=(counts[item.classification]??0)+1;
 const componentReviewCount=items.reduce((n,item)=>n+item.accountingComponents.length,0);
 const reviewCount=items.filter(x=>x.pnlTreatment==="REVIEW_REQUIRED"||x.pnlTreatment==="UNKNOWN_REQUIRES_REVIEW"||
   x.pnlTreatment==="DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION").length+componentReviewCount;
 return Object.freeze({
  mode:"demo",readOnly:true,riskEngineEligible:false,realizedPnlEmitted:false,
  total:items.length,reviewCount,componentReviewCount,counts:Object.freeze(counts),items:Object.freeze(items),
  status:reviewCount===0?"CLASSIFIED_WITH_NO_PNL_IMPORT":"REVIEW_REQUIRED",
  limitations:Object.freeze([
   "Classification uses the live OKX subtype catalog but only a conservative allowlist of known meanings.",
   "A category label is not proof that its cash movement is fully reconciled to positions, fills, fees or funding.",
   "Funding and trade bills are not added to realized PnL because they can overlap dedicated source feeds.",
   "Fee/rebate and interest fields are surfaced as separate reconciliation evidence and are never added to PnL by this classifier.",
   "Unknown or unverified type/subtype pairs remain review-required.",
   "This output is diagnostic only and is never eligible as a Risk Engine input."
  ])
 });
}


/**
 * Classifies the persisted raw bill ledger. An incomplete import is explicitly
 * surfaced and can never be represented as a complete account classification.
 */
export function classifyPersistedOkxDemoAccountBills({mode,ledger,subtypeCatalog}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!ledger||typeof ledger.getAccountBills!=="function"||
    typeof ledger.getAccountBillsCheckpoint!=="function")fail("ACCOUNT_BILLS_LEDGER_REQUIRED");
 const checkpoint=ledger.getAccountBillsCheckpoint("okx_demo_account_bills:USDT");
 if(!checkpoint)fail("ACCOUNT_BILLS_IMPORT_CHECKPOINT_REQUIRED");
 const rows=ledger.getAccountBills();
 const accountBills={
  source:SOURCE,mode:"demo",readOnly:true,
  data:rows.map(row=>row.raw)
 };
 const result=classifyOkxDemoAccountBills({mode,accountBills,subtypeCatalog});
 const complete=checkpoint.complete===true;
 return Object.freeze({
  ...result,
  historyComplete:complete,
  historyScope:"OKX_ACCOUNT_BILLS_ARCHIVE_LAST_3_MONTHS",
  completenessScope:"PAGINATION_COMPLETE_WITHIN_EXCHANGE_ENDPOINT_RETENTION_ONLY",
  checkpoint:Object.freeze({
   cursorBillId:checkpoint.cursorBillId,pagesCommitted:checkpoint.pagesCommitted,
   rowsCommitted:checkpoint.rowsCommitted,updatedAt:checkpoint.updatedAt
  }),
  status:!complete?"HISTORY_INCOMPLETE":result.status,
  riskEngineEligible:false
 });
}
