import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoOrderReconciler } from "../src/okx-demo-order-reconciler.js";

const now=1800000000000;
const proposal={
 mode:"demo",product:"SWAP",instrumentId:"BTC-USDT-SWAP",direction:"long",side:"long",
 clientOrderId:"demoOrder0001",algoClientOrderId:"demoProtect0001",
 contractValue:"0.0001",sz:"1",px:"50000",
 tpTriggerPx:"52000",slTriggerPx:"49000"
};
const tagged=data=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data});
const riskState=(overrides={})=>({
 mode:"demo",readOnly:true,source:"OKX_DEMO_RECONCILIATION",
 accountSnapshotTimestamp:now,openPositions:[],positionRisk:[],...overrides
});
function setup({order,algo=[],history=[],state=riskState(),orderRows=[order],clock=()=>now,onHistory}={}){
 const calls={risk:0,recorded:[],frozen:[],deferred:[],historyLookups:0,algoLookups:0};
 const ledger={
  async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal};},
  async recordReconciliation(input){calls.recorded.push(input);return {intentId:"intent-1",state:input.observation.state,scopeFrozen:false};},
  async freezeScope(input){calls.frozen.push(input);return {frozen:true};},
  async deferReconciliation(input){calls.deferred.push(input);return {nextReconcileAt:input.now+input.retryAfterMs};}
 };
 const accountClient={
  async getOrderByClientId(instId,clOrdId){assert.equal(instId,proposal.instrumentId);assert.equal(clOrdId,proposal.clientOrderId);return tagged(orderRows);},
  async getAlgoOrderByClientId(id){calls.algoLookups++;assert.equal(id,proposal.algoClientOrderId);return tagged(algo);},
  async getPositionsHistory(instId){assert.equal(instId,proposal.instrumentId);calls.historyLookups=(calls.historyLookups||0)+1;onHistory?.();return tagged(history);}
 };
 const reconciler=createOkxDemoOrderReconciler({
  mode:"demo",accountClient,ledger,getRiskState:async()=>{calls.risk++;return state;},
  clock,maxSnapshotAgeMs:5000
 });
 return {reconciler,calls};
}
const liveOrder={instId:proposal.instrumentId,clOrdId:proposal.clientOrderId,ordId:"ord-1",
 side:"buy",tdMode:"isolated",ordType:"limit",sz:"1",px:"50000",accFillSz:"0",avgPx:"0",state:"live",
 cTime:String(now-2000),uTime:String(now-1000)};
const filledOrder={...liveOrder,accFillSz:"1",avgPx:"50000",fillTime:String(now-1500),state:"filled"};
const liveAlgo={instId:proposal.instrumentId,algoClOrdId:proposal.algoClientOrderId,state:"live",
 side:"sell",tdMode:"isolated",posSide:"net",sz:"1",tpTriggerPx:"52000",slTriggerPx:"49000",
 tpTriggerPxType:"mark",slTriggerPxType:"mark",tpOrdPx:"-1",slOrdPx:"-1"};

test("reconciles a filled order and verifies protection against a fresh position snapshot",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[liveAlgo],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"FILLED");
 assert.equal(observation.cumulativeFilledNotionalUsdt,5);
 assert.equal(observation.positionNotionalUsdt,5.2);
 assert.equal(observation.reconciledFilledNotionalUsdt,5);
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.protectionVerified,true);
 assert.equal(calls.frozen.length,0);
});

test("acknowledged unfilled parent remains reserved without false TP/SL failure",async()=>{
 const {reconciler,calls}=setup({order:liveOrder,algo:[]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"ACKNOWLEDGED");
 assert.equal(observation.cumulativeFilledNotionalUsdt,0);
 assert.equal(observation.remainingOrderNotionalUsdt,5);
 assert.equal(observation.protectionVerified,false);
 assert.equal(observation.positionReconciled,true);
 assert.equal(calls.frozen.length,0);
});

test("partial fill without active protection is recorded for fail-closed freeze",async()=>{
 const order={...liveOrder,accFillSz:"0.4",avgPx:"50000",fillTime:String(now-1500),state:"partially_filled"};
 const {reconciler,calls}=setup({
  order,algo:[],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.1,marginUsdt:1.05}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:0.4}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"PARTIALLY_FILLED");
 assert.equal(observation.cumulativeFilledNotionalUsdt,2);
 assert.equal(observation.remainingOrderNotionalUsdt,3);
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.protectionVerified,false);
});



test("does not query an attached algo before the parent order is fully filled",async()=>{
 const order={...liveOrder,accFillSz:"0.4",avgPx:"50000",fillTime:String(now-1500),state:"partially_filled"};
 const {reconciler,calls}=setup({order,algo:[],state:riskState({
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.1,marginUsdt:1.05}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:0.4}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.state,"PARTIALLY_FILLED");
 assert.equal(calls.algoLookups,0);
});

test("position snapshot after the last fill but before later cancellation update can reconcile the fill",async()=>{
 const order={...filledOrder,cTime:String(now-2000),fillTime:String(now-1500),uTime:String(now-1000)};
 const {reconciler,calls}=setup({order,algo:[liveAlgo],state:riskState({
  accountSnapshotTimestamp:now-1500,
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.reconciledFilledNotionalUsdt,5);
 assert.equal(observation.exchangeOrderFillAt,now-1500);
 assert.equal(observation.exchangeOrderUpdatedAt,now-1000);
 assert.equal(observation.accountSnapshotAt,now-1500);
});

test("terminal flat position is reconciled from matching read-only position history",async()=>{
 const order={...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000",fillTime:String(now-1500),
  cTime:String(now-2000),uTime:String(now-500)};
  const history=[{instType:"SWAP",instId:proposal.instrumentId,posSide:"long",direction:"long",mgnMode:"isolated",
   closeTotalPos:"1",cTime:String(now-1500),uTime:String(now-1000)}];
 const {reconciler,calls}=setup({order,history,state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"CANCELED");
 assert.equal(observation.positionNotionalUsdt,0);
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.reconciledFilledNotionalUsdt,5);
 assert.equal(observation.protectionVerified,false);
 assert.equal(calls.historyLookups,1);
 assert.equal(calls.frozen.length,0);
});

test("rechecks account snapshot age after terminal position-history lookup",async()=>{
 let currentTime=now;
 const order={...filledOrder,state:"canceled",cTime:String(now-2000),uTime:String(now-1000)};
 const history=[{instType:"SWAP",instId:proposal.instrumentId,posSide:"long",direction:"long",mgnMode:"isolated",
  closeTotalPos:"1",cTime:String(now-1500),uTime:String(now-500)}];
 const {reconciler,calls}=setup({order,history,state:riskState(),clock:()=>currentTime,onHistory:()=>{currentTime=now+6000;}});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
 assert.equal(calls.frozen[0].now,now+6000);
});

test("one missing order lookup remains UNKNOWN and does not release the reservation",async()=>{
 const {reconciler,calls}=setup({order:null,orderRows:[]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ORDER_NOT_FOUND_UNRESOLVED");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,0);
 assert.equal(calls.deferred.length,1);
 assert.equal(calls.deferred[0].reason,"ORDER_LOOKUP_NOT_FOUND");
 assert.equal(calls.risk,0);
});

test("exchange or risk-state mismatch freezes the entire account scope",async()=>{
 const {reconciler,calls}=setup({
  order:{...filledOrder,side:"sell"},
  algo:[liveAlgo]
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(calls.recorded.length,0);
 assert.deepEqual(calls.frozen,[{intentId:"intent-1",reason:"RECONCILIATION_FAILED",now}]);
});

test("rejects invalid mode and incomplete dependencies",()=>{
 assert.throws(()=>createOkxDemoOrderReconciler({mode:"live"}),/DEMO_MODE_REQUIRED/);
});

test("accepts a close after the last fill even when cancellation updates the order later",async()=>{
 const order={...filledOrder,state:"canceled",cTime:String(now-3000),fillTime:String(now-1500),uTime:String(now-500)};
 const history=[{instType:"SWAP",instId:proposal.instrumentId,posSide:"long",direction:"long",mgnMode:"isolated",
  closeTotalPos:"1",cTime:String(now-2000),uTime:String(now-1000)}];
 const {reconciler,calls}=setup({order,history,state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(calls.recorded[0].observation.exchangeOrderFillAt,now-1500);
});

test("rejects closed-position history that predates the last fill",async()=>{
 const order={...filledOrder,state:"canceled",cTime:String(now-3000),fillTime:String(now-1000),uTime:String(now-500)};
 const history=[{instType:"SWAP",instId:proposal.instrumentId,posSide:"long",direction:"long",mgnMode:"isolated",
  closeTotalPos:"1",cTime:String(now-2500),uTime:String(now-1500)}];
 const {reconciler,calls}=setup({order,history,state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.positionReconciled,false);
 assert.equal(calls.recorded[0].observation.reconciledFilledNotionalUsdt,0);
});
