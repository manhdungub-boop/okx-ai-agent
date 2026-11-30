import test from "node:test";
import assert from "node:assert/strict";
import { reconcileOkxDemoAccountBillsToPnlLedger } from "../src/okx-demo-account-bill-pnl-reconciliation.js";

const bill = (billId,type,subType,instId,balChg) => ({
  ccy:"USDT",billId:String(billId),ts:"1799999999000",type:String(type),
  subType:String(subType),instId,balChg:String(balChg)
});
const events = [
  {eventType:"realized_pnl",source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:101",pnlUsdt:-0.12,details:{instrumentId:"BTC-USDT-SWAP"}},
  {eventType:"realized_pnl",source:"okx_demo_funding",sourceRef:"ETH-USDT-SWAP:202",pnlUsdt:0.03,details:{instrumentId:"ETH-USDT-SWAP"}}
];
const classification = {
  mode:"demo",readOnly:true,items:[
    {billId:"101",classification:"TRADE_BILL_REQUIRES_FILL_RECONCILIATION"},
    {billId:"202",classification:"FUNDING_FEE_REQUIRES_DEDUPLICATION"}
  ]
};
const makeLedger = ({rows=[bill(101,2,5,"BTC-USDT-SWAP",-0.12),bill(202,8,173,"ETH-USDT-SWAP",0.03)],ledgerEvents=events,complete=true}={}) => ({
  getAccountBills:()=>rows.map(raw=>({raw})),
  getEvents:()=>ledgerEvents,
  getAccountBillsCheckpoint:()=>({complete})
});

test("matches trade and funding bills to normalized events by instrument and exchange bill ID",()=>{
  const result=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger(),billClassification:classification
  });
  assert.equal(result.status,"MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS");
  assert.equal(result.matchedCount,2);
  assert.equal(result.accountBillsHistoryScope,"OKX_ACCOUNT_BILLS_ARCHIVE_LAST_3_MONTHS");
  assert.equal(result.accountBillsCompletenessScope,"PAGINATION_COMPLETE_WITHIN_EXCHANGE_ENDPOINT_RETENTION_ONLY");
  assert.equal(result.unresolvedCount,0);
  assert.equal(result.riskEngineEligible,false);
});

test("fails closed for missing source event, amount mismatch and incomplete bills history",()=>{
  const missing=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger({ledgerEvents:events.slice(0,1)}),billClassification:classification
  });
  assert.equal(missing.status,"ACCOUNT_BILL_SOURCE_RECONCILIATION_GAP");
  assert.ok(missing.unresolved.some(x=>x.reason==="NORMALIZED_PNL_EVENT_MISSING"));
  const mismatch=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger({rows:[bill(101,2,5,"BTC-USDT-SWAP",-0.2),bill(202,8,173,"ETH-USDT-SWAP",0.03)]}),billClassification:classification
  });
  assert.ok(mismatch.unresolved.some(x=>x.reason==="ACCOUNT_BILL_LEDGER_AMOUNT_MISMATCH"));
  const incomplete=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger({complete:false}),billClassification:classification
  });
  assert.equal(incomplete.status,"ACCOUNT_BILLS_HISTORY_INCOMPLETE");
  assert.equal(incomplete.riskEngineEligible,false);
});

test("matches liquidation and ADL bills to fill references and exposes position-history evidence without upgrading proof",()=>{
  const liquidationFill={eventType:"realized_pnl",source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:303",pnlUsdt:-0.2,details:{instrumentId:"BTC-USDT-SWAP"}};
  const adlFill={eventType:"realized_pnl",source:"okx_demo_fills",sourceRef:"ETH-USDT-SWAP:404",pnlUsdt:0.5,details:{instrumentId:"ETH-USDT-SWAP"}};
  const ledger=makeLedger({
    rows:[
      bill(101,2,5,"BTC-USDT-SWAP",-0.12),
      bill(202,8,173,"ETH-USDT-SWAP",0.03),
      bill(303,5,104,"BTC-USDT-SWAP",-0.2),
      bill(404,9,125,"ETH-USDT-SWAP",0.5)
    ],
    ledgerEvents:[...events,liquidationFill,adlFill]
  });
  ledger.getPositionsHistory=instrumentId=>instrumentId==="BTC-USDT-SWAP"
    ? [{instId:instrumentId,type:"3",uTime:"1799999999000",liqPenalty:"-0.2",realizedPnl:"-1.2"}]
    : [{instId:instrumentId,type:"5",uTime:"1799999999000",liqPenalty:"0",realizedPnl:"0.5"}];
  const result=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger,billClassification:{
      ...classification,items:[
        ...classification.items,
        {billId:"303",classification:"LIQUIDATION_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION"},
        {billId:"404",classification:"ADL_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION"}
      ]
    }
  });
  assert.equal(result.matchedCount,4);
  assert.equal(result.matchedByClassification.LIQUIDATION_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION,1);
  assert.equal(result.matchedByClassification.ADL_BILL_REQUIRES_FILL_AND_POSITION_RECONCILIATION,1);
  assert.equal(result.positionHistoryEvidence["BTC-USDT-SWAP"].liquidationPenaltyUsdt,-0.2);
  assert.equal(result.positionHistoryEvidence["ETH-USDT-SWAP"].adlPositionCount,1);
  assert.equal(result.status,"MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS");
  assert.equal(result.riskEngineEligible,false);
});

test("requires Demo mode and a trusted classification result",()=>{
  assert.throws(()=>reconcileOkxDemoAccountBillsToPnlLedger({mode:"live"}),/DEMO_MODE_REQUIRED/);
  assert.throws(()=>reconcileOkxDemoAccountBillsToPnlLedger({mode:"demo",ledger:makeLedger()}),/ACCOUNT_BILL_CLASSIFICATION_REQUIRED/);
});


test("keeps every non-PnL and unrecognized account bill visible as unresolved",()=>{
  const result=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger({rows:[
      bill(101,2,5,"BTC-USDT-SWAP",-0.12),
      bill(202,8,173,"ETH-USDT-SWAP",0.03),
      bill(505,1,11,"BTC-USDT-SWAP",25),
      bill(606,1,11,"BTC-USDT-SWAP",-0.4),
      bill(707,1,11,"BTC-USDT-SWAP",-0.02)
    ]}),billClassification:{
      ...classification,
      items:[
        ...classification.items,
        {billId:"505",classification:"TRANSFER_NON_PNL",pnlTreatment:"EXCLUDE_FROM_TRADING_PNL",balanceChangeUsdt:25},
        {billId:"606",classification:"REVIEW_REQUIRED",pnlTreatment:"UNKNOWN_REQUIRES_REVIEW",balanceChangeUsdt:-0.4},
        {billId:"707",classification:"FEE_REQUIRES_REVIEW",pnlTreatment:"DO_NOT_ADD_WITHOUT_SOURCE_RECONCILIATION",balanceChangeUsdt:-0.02}
      ]
    }
  });
  assert.equal(result.unresolvedCount,3);
  assert.ok(result.unresolved.some(x=>x.billId==="505"&&
    x.reason==="NON_PNL_BALANCE_MOVEMENT_REQUIRES_SEPARATE_RECONCILIATION"));
  assert.ok(result.unresolved.some(x=>x.billId==="606"&&
    x.reason==="ACCOUNT_BILL_CLASSIFICATION_REQUIRES_REVIEW"));
  assert.ok(result.unresolved.some(x=>x.billId==="707"&&
    x.reason==="ACCOUNT_BILL_CLASSIFICATION_REQUIRES_REVIEW"));
  assert.equal(result.riskEngineEligible,false);
  assert.equal(result.status,"ACCOUNT_BILL_SOURCE_RECONCILIATION_GAP");
});


test("fails closed when a raw account bill is absent from classification coverage",()=>{
  const result=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",
    ledger:makeLedger({rows:[
      bill(101,2,5,"BTC-USDT-SWAP",-0.12),
      bill(202,8,173,"ETH-USDT-SWAP",0.03),
      bill(303,1,11,"BTC-USDT-SWAP",25)
    ]}),
    billClassification:classification
  });
  assert.ok(result.unresolved.some(x=>x.billId==="303"&&
    x.reason==="RAW_ACCOUNT_BILL_MISSING_CLASSIFICATION"));
  assert.equal(result.riskEngineEligible,false);
  assert.equal(result.status,"ACCOUNT_BILL_SOURCE_RECONCILIATION_GAP");
});

test("fails closed for duplicate or orphan classification bill IDs",()=>{
  const duplicate=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger(),
    billClassification:{...classification,items:[
      ...classification.items,
      {billId:"101",classification:"TRADE_BILL_REQUIRES_FILL_RECONCILIATION"}
    ]}
  });
  assert.ok(duplicate.unresolved.some(x=>x.billId==="101"&&
    x.reason==="DUPLICATE_CLASSIFICATION_BILL_ID"));
  const orphan=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",ledger:makeLedger(),
    billClassification:{...classification,items:[
      ...classification.items,
      {billId:"999",classification:"REVIEW_REQUIRED"}
    ]}
  });
  assert.ok(orphan.unresolved.some(x=>x.billId==="999"&&
    x.reason==="CLASSIFICATION_REFERENCES_MISSING_RAW_BILL"));
  assert.equal(orphan.riskEngineEligible,false);
});


test("independently reconciles account-bill fee, fill PnL, trade ID and order ID against the fill event",()=>{
  const fillEvent={eventType:"realized_pnl",source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:101",pnlUsdt:-0.13,details:{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-101",orderId:"order-101",feeUsdt:-0.03,fillPnlUsdt:-0.1}};
  const accountTrade={...bill(101,2,5,"BTC-USDT-SWAP",-0.13),fee:"-0.03",pnl:"-0.1",tradeId:"trade-101",ordId:"order-101"};
  const result=reconcileOkxDemoAccountBillsToPnlLedger({mode:"demo",ledger:makeLedger({rows:[accountTrade,bill(202,8,173,"ETH-USDT-SWAP",0.03)],ledgerEvents:[fillEvent,events[1]]}),billClassification:classification});
  assert.equal(result.matchedCount,2);
  assert.equal(result.feeComponentMatchCount,1);
  assert.equal(result.pnlComponentMatchCount,1);
  assert.equal(result.feeComponentMatches[0].differenceUsdt,0);
  assert.equal(result.pnlComponentMatches[0].differenceUsdt,0);
  assert.equal(result.unresolvedCount,0);
  assert.equal(result.riskEngineEligible,false);
});

test("fails closed when net balance matches but fee, fill PnL, trade ID or order ID differs",()=>{
  const fillEvent={eventType:"realized_pnl",source:"okx_demo_fills",sourceRef:"BTC-USDT-SWAP:101",pnlUsdt:-0.13,details:{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-101",orderId:"order-101",feeUsdt:-0.03,fillPnlUsdt:-0.1}};
  const accountTrade={...bill(101,2,5,"BTC-USDT-SWAP",-0.13),fee:"-0.02",pnl:"-0.11",tradeId:"trade-wrong",ordId:"order-wrong"};
  const result=reconcileOkxDemoAccountBillsToPnlLedger({mode:"demo",ledger:makeLedger({rows:[accountTrade,bill(202,8,173,"ETH-USDT-SWAP",0.03)],ledgerEvents:[fillEvent,events[1]]}),billClassification:classification});
  assert.equal(result.matchedCount,2);
  assert.equal(result.feeComponentMatchCount,0);
  assert.equal(result.pnlComponentMatchCount,0);
  assert.ok(result.unresolved.some(x=>x.reason==="ACCOUNT_BILL_FILL_FEE_MISMATCH"));
  assert.ok(result.unresolved.some(x=>x.reason==="ACCOUNT_BILL_FILL_PNL_MISMATCH"));
  assert.ok(result.unresolved.some(x=>x.reason==="ACCOUNT_BILL_TRADE_ID_MISMATCH"));
  assert.ok(result.unresolved.some(x=>x.reason==="ACCOUNT_BILL_ORDER_ID_MISMATCH"));
  assert.equal(result.riskEngineEligible,false);
});

test("does not claim fee or PnL component reconciliation when fill evidence is absent",()=>{
  const accountTrade={...bill(101,2,5,"BTC-USDT-SWAP",-0.13),fee:"-0.03",pnl:"-0.1",tradeId:"trade-101",ordId:"order-101"};
  const result=reconcileOkxDemoAccountBillsToPnlLedger({mode:"demo",ledger:makeLedger({rows:[accountTrade,bill(202,8,173,"ETH-USDT-SWAP",0.03)],ledgerEvents:events.slice(1)}),billClassification:classification});
  assert.equal(result.feeComponentMatchCount,0);
  assert.ok(result.unresolved.some(x=>x.reason==="NORMALIZED_PNL_EVENT_MISSING"));
  assert.equal(result.riskEngineEligible,false);
});


test("tracks nonzero interest field coverage separately without claiming independent accrued-interest reconciliation",()=>{
  const interestBill={...bill(505,1,11,"BTC-USDT-SWAP",-0.03),interest:"-0.03",fee:"0",pnl:"0"};
  const result=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",
    ledger:makeLedger({rows:[bill(101,2,5,"BTC-USDT-SWAP",-0.12),bill(202,8,173,"ETH-USDT-SWAP",0.03),interestBill]}),
    billClassification:{...classification,items:[
      ...classification.items,
      {billId:"505",classification:"TRANSFER_NON_PNL",pnlTreatment:"EXCLUDE_FROM_TRADING_PNL",interestAmountUsdt:-0.03}
    ]}
  });
  assert.equal(result.interestComponentMatchCount,1);
  assert.equal(result.interestComponentMatches[0].interestUsdt,-0.03);
  assert.equal(result.interestComponentMatches[0].status,"RAW_BILL_FIELD_COVERAGE_ONLY_NOT_INDEPENDENT_SOURCE_RECONCILIATION");
  assert.equal(result.interestReconciliationStatus,"RAW_BILL_FIELD_COVERAGE_ONLY_NOT_INDEPENDENT_SOURCE_RECONCILIATION");
  assert.equal(result.riskEngineEligible,false);
});

test("fails closed when raw bill interest is missing from or differs from classifier evidence",()=>{
  const interestBill={...bill(505,1,11,"BTC-USDT-SWAP",-0.03),interest:"-0.03"};
  const result=reconcileOkxDemoAccountBillsToPnlLedger({
    mode:"demo",
    ledger:makeLedger({rows:[bill(101,2,5,"BTC-USDT-SWAP",-0.12),bill(202,8,173,"ETH-USDT-SWAP",0.03),interestBill]}),
    billClassification:{...classification,items:[
      ...classification.items,
      {billId:"505",classification:"TRANSFER_NON_PNL",pnlTreatment:"EXCLUDE_FROM_TRADING_PNL",interestAmountUsdt:-0.02}
    ]}
  });
  assert.ok(result.unresolved.some(x=>x.billId==="505"&&x.reason==="ACCOUNT_BILL_INTEREST_FIELD_CLASSIFICATION_MISMATCH"));
  assert.equal(result.interestComponentMatchCount,0);
  assert.equal(result.riskEngineEligible,false);
});
