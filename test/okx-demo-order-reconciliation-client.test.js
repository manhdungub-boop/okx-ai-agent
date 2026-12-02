import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoOrderReconciliationClient } from "../src/okx-demo-order-reconciliation-client.js";

const proposal={instrumentId:"BTC-USDT-SWAP",clientOrderId:"demoOrder0001",algoClientOrderId:"demoProtect0001",tpTriggerPx:"52000.0",slTriggerPx:"49000.0"};
const parent={instType:"SWAP",instId:"BTC-USDT-SWAP",clOrdId:"demoOrder0001",ordId:"order-123",state:"filled",
 tdMode:"isolated",side:"buy",posSide:"net",sz:"1",accFillSz:"1",avgPx:"50000",
 attachAlgoOrds:[{attachAlgoClOrdId:"demoProtect0001",tpTriggerPx:"52000.0",tpTriggerPxType:"mark",slTriggerPx:"49000.0",slTriggerPxType:"mark"}],cTime:"1799999999000",fillTime:"1799999999500",uTime:"1800000000000"};
const algo={instType:"SWAP",instId:"BTC-USDT-SWAP",algoClOrdId:"demoProtect0001",algoId:"algo-123",state:"live",
 tdMode:"isolated",side:"sell",posSide:"net",sz:"1",tpTriggerPx:"52000.0",tpTriggerPxType:"mark",tpOrdPx:"-1",
 slTriggerPx:"49000.0",slTriggerPxType:"mark",slOrdPx:"-1",uTime:"1800000000000"};
function response(data,code="0"){return {status:200,ok:true,headers:{get:n=>n==="content-type"?"application/json":null},async arrayBuffer(){return new TextEncoder().encode(JSON.stringify({code,data})).buffer;}};}
function clientFor(responses){
 const paths=[];
 const client=createOkxDemoOrderReconciliationClient({
  mode:"demo",readOnly:true,signer:{mode:"demo",readOnly:true,async signGet(path){paths.push(path);return {"x-simulated-trading":"1"};}},
  fetchImpl:async(url,options)=>{assert.equal(options.method,"GET");assert.equal(options.redirect,"error");return response(responses.shift()||[]);}
 });
 return {client,paths};
}
test("queries parent and attached algo read-only, verifies live mark-price TP/SL coverage",async()=>{
 const {client,paths}=clientFor([[parent],[algo]]);
 const order=await client.getOrder({instId:"BTC-USDT-SWAP",clOrdId:proposal.clientOrderId});
 assert.equal(order.found,true);
 const result=await client.reconcileProtection({proposal,order});
 assert.equal(result.protectionStatus,"VERIFIED");
 assert.equal(result.protectionVerified,true);
 assert.deepEqual(paths,[
  "/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=demoOrder0001",
  "/api/v5/trade/order-algo?algoClOrdId=demoProtect0001"
 ]);
});
test("does not treat a partially filled parent as protected before full fill",async()=>{
 const partial={...parent,state:"partially_filled",accFillSz:"0.5"};
 const {client,paths}=clientFor([[partial]]);
 const order=await client.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId});
 const result=await client.reconcileProtection({proposal,order});
 assert.equal(result.protectionStatus,"PENDING_PARENT_FULL_FILL");
 assert.equal(result.protectionVerified,false);
 assert.equal(paths.length,1);
});
test("missing attached algo after parent fill is explicitly unprotected",async()=>{
 const {client}=clientFor([[parent],[]]);
 const order=await client.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId});
 const result=await client.reconcileProtection({proposal,order});
 assert.equal(result.protectionStatus,"MISSING");
 assert.equal(result.protectionVerified,false);
});

test("classifies a canceled parent with partial fills as terminal and unprotected",async()=>{
 const canceled={...parent,state:"canceled",accFillSz:"0.5"};
 const {client,paths}=clientFor([[canceled]]);
 const order=await client.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId});
 const result=await client.reconcileProtection({proposal,order});
 assert.equal(result.parentTerminal,true);
 assert.equal(result.protectionStatus,"CANCELED_PARTIAL_UNPROTECTED");
 assert.equal(result.protectionVerified,false);
 assert.equal(paths.length,1);
});

test("does not certify an effective triggered algo as active TP/SL protection",async()=>{
 const triggered={...algo,state:"effective"};
 const {client}=clientFor([[parent],[triggered]]);
 const order=await client.getOrder({instId:"BTC-USDT-SWAP",clOrdId:proposal.clientOrderId});
 const result=await client.reconcileProtection({proposal,order});
 assert.equal(result.protectionStatus,"MISMATCH");
 assert.equal(result.protectionVerified,false);
});

test("matches normalized trigger decimals and the opposite closing side",async()=>{
 const normalized={...algo,side:"sell",tpTriggerPx:"52000",slTriggerPx:"49000"};
 const {client}=clientFor([[parent],[normalized]]);
 const order=await client.getOrder({instId:"BTC-USDT-SWAP",clOrdId:proposal.clientOrderId});
 const result=await client.reconcileProtection({proposal,order});
 assert.equal(result.protectionStatus,"VERIFIED");
});

test("rejects wrong instrument, malformed response and non-Demo signing header",async()=>{
 const {client}=clientFor([[{...parent,instId:"DOGE-USDT-SWAP"}]]);
 await assert.rejects(()=>client.getOrder({instId:"BTC-USDT-SWAP",clOrdId:proposal.clientOrderId}),/ORDER_LOOKUP_RESPONSE_INVALID/);
 const noDemo=createOkxDemoOrderReconciliationClient({
  mode:"demo",readOnly:true,signer:{mode:"demo",readOnly:true,async signGet(){return {"x-simulated-trading":"0"};}},
  fetchImpl:async()=>{throw new Error("must not fetch");}
 });
 await assert.rejects(()=>noDemo.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId}),/DEMO_RECONCILIATION_HEADER_REQUIRED/);
 await assert.rejects(()=>client.getOrder({instId:"DOGE-USDT-SWAP",clOrdId:proposal.clientOrderId}),/ORDER_LOOKUP_PARAMETERS_INVALID/);
});

test("normalizes OKX 51603 to a verified missing parent order only for parent lookup",async()=>{
 const paths=[];
 const client=createOkxDemoOrderReconciliationClient({
  mode:"demo",readOnly:true,
  signer:{mode:"demo",readOnly:true,async signGet(path){paths.push(path);return {"x-simulated-trading":"1"};}},
  fetchImpl:async()=>response([],"51603")
 });
 const result=await client.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId});
 assert.deepEqual(result,{found:false,verified:true,source:"OKX_DEMO_READ_ONLY"});
 await assert.rejects(()=>client.getAttachedAlgoOrder({algoClOrdId:proposal.algoClientOrderId}),/OKX_DEMO_RECONCILIATION_API_ERROR/);
 assert.equal(paths.length,2);
});

test("preserves normal found-parent parsing after 51603 normalization",async()=>{
 const {client}=clientFor([[parent]]);
 const result=await client.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId});
 assert.equal(result.found,true);
 assert.equal(result.order.ordId,"order-123");
});

test("rejects filled parent orders without a valid last-fill timestamp",async()=>{
 const invalid={...parent,fillTime:""};
 const {client}=clientFor([[invalid]]);
 await assert.rejects(()=>client.getOrder({instId:proposal.instrumentId,clOrdId:proposal.clientOrderId}),/ORDER_FILL_TIMESTAMP_INVALID/);
});
