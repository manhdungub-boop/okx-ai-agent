import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoExecutionClient } from "../src/okx-demo-execution-client.js";

const now=1800000000000;
const body=JSON.stringify({
 instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"demoOrder0001",side:"buy",
 ordType:"limit",px:"50000.0",sz:"1",
 attachAlgoOrds:[{attachAlgoClOrdId:"demoProtect0001",tpTriggerPx:"52000.0",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"49000.0",slTriggerPxType:"mark",slOrdPx:"-1"}]
});
const headers={
 "OK-ACCESS-KEY":"demo-key","OK-ACCESS-SIGN":"signed-value",
 "OK-ACCESS-TIMESTAMP":"2026-12-01T00:00:00.000Z",
 "OK-ACCESS-PASSPHRASE":"demo-passphrase",
 "x-simulated-trading":"1","content-type":"application/json"
};
const policy={maxAggregateExposureUsdt:50,maxConcurrentPositions:2,maxSnapshotAgeMs:5000,maxMarketDataAgeMs:5000,maxPositionNotionalUsdt:25};
const signerAuthority=Object.freeze({trustedExecutionClient:true});
const instrumentMetadata={instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",ctVal:"0.0001",
 ctValCcy:"BTC",settleCcy:"USDT",lotSz:"1",minSz:"1",tickSz:"0.1"};
function setup({fetchImpl,signerOverride,marketDataTimestamp=now,ledgerOverrides={},getIntentOverride}={}){
 const calls={claims:[],outcomes:[],postStarts:[],preflightFailures:[],requests:[]};
 const proposal={mode:"demo",product:"SWAP",accountScopeId:"scope-a",instrumentId:"BTC-USDT-SWAP",
  direction:"long",positionMode:"net_mode",leverage:2,marginMode:"isolated",orderType:"limit",
  clientOrderId:"demoOrder0001",algoClientOrderId:"demoProtect0001",
  sz:"1",px:"50000.0",markPrice:"50000.0",slTriggerPx:"49000.0",tpTriggerPx:"52000.0",
  instrumentMetadata,orderBodyJson:body,marketDataTimestamp};
 const ledger={
  async getIntent(id){
   const base={intent_id:id,state:"APPROVED",fingerprint:"a".repeat(64),proposal,risk_policy_json:JSON.stringify(policy)};
   return getIntentOverride?getIntentOverride(base,id):base;
  },
  async claimSubmission(input){calls.claims.push(input);return {claimed:true,state:"SUBMITTING",clOrdId:"demoOrder0001"};},
  async markPostStarted(input){calls.postStarts.push(input);return {marked:true,intentId:input.intentId,postStartedAt:now};},
  async recordPreflightFailure(input){calls.preflightFailures.push(input);return {intentId:input.intentId,state:"LOCAL_FAILED"};},
  async recordSubmissionOutcome(input){calls.outcomes.push(input);return {intentId:input.intentId,state:input.outcome};},
  ...ledgerOverrides
 };
 const signer=signerOverride||{mode:"demo",writeEnabled:true,async signOrder(input){
  assert.equal(input.method,"POST");assert.equal(input.path,"/api/v5/trade/order");assert.equal(input.body,body);
  assert.equal(input.proposal.instrumentId,"BTC-USDT-SWAP");
  assert.equal(input.authority,signerAuthority);
  assert.equal("instrument" in input,false);
  assert.equal("positionMode" in input,false);
  assert.equal("maxNotionalUsdt" in input,false);
  return {mode:"demo",writeEnabled:true,method:"POST",path:"/api/v5/trade/order",body,headers};
 }};
 const client=createOkxDemoExecutionClient({
  mode:"demo",writeEnabled:true,signer,signerAuthority,ledger,
  getReconciledState:async()=>({mode:"demo",readOnly:true,source:"OKX_DEMO_RECONCILIATION",accountSnapshotTimestamp:now,equityUsdt:50,openPositions:[]}),
  getLeverageInfo:async()=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]}),
  policy,
  fetchImpl:async(url,options)=>{calls.requests.push({url,options});return fetchImpl?fetchImpl(url,options):new Response(
   JSON.stringify({code:"0",data:[{sCode:"0",clOrdId:"demoOrder0001",ordId:"order-123"}]}),
   {status:200,headers:{"content-type":"application/json"}}
  );},
  clock:()=>now,timeoutMs:500
 });
 return {client,calls,ledger};
}
test("submits one exact signed Demo POST and durably records exchange acknowledgement",async()=>{
 const {client,calls}=setup();
 const result=await client.submitApprovedIntent({intentId:"intent-1",fingerprint:"a".repeat(64)});
 assert.deepEqual(result,{submitted:true,status:"ACKNOWLEDGED",intentId:"intent-1",exchangeOrderId:"order-123"});
 assert.equal(calls.requests.length,1);
 assert.equal(calls.requests[0].url,"https://openapi.okx.com/api/v5/trade/order");
 assert.equal(calls.requests[0].options.method,"POST");
 assert.equal(calls.requests[0].options.headers["x-simulated-trading"],"1");
 assert.equal(calls.requests[0].options.body,body);
 assert.equal(calls.claims.length,1);
 assert.equal(calls.postStarts.length,1);
 assert.equal(calls.outcomes[0].outcome,"ACKNOWLEDGED");
});

test("stale approved market data is rejected before the durable submission claim",async()=>{
 const {client,calls}=setup({marketDataTimestamp:now-6000});
 await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-stale",fingerprint:"a".repeat(64)}),/APPROVED_MARKET_DATA_STALE/);
 assert.equal(calls.claims.length,0);
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes.length,0);
});

test("network failure after POST starts records UNKNOWN and never retries",async()=>{
 const {client,calls}=setup({fetchImpl:async()=>{throw new Error("connection reset");}});
 const result=await client.submitApprovedIntent({intentId:"intent-2",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,1);
 assert.equal(calls.postStarts.length,1);
 assert.equal(calls.outcomes.length,1);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
});
test("local signer failure is terminally recorded before any exchange POST",async()=>{
 const signer={mode:"demo",writeEnabled:true,async signOrder(){throw new Error("signing failed");}};
 const {client,calls}=setup({signerOverride:signer});
 const result=await client.submitApprovedIntent({intentId:"intent-3",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"LOCAL_PREFLIGHT_FAILED_NO_EXCHANGE_REQUEST");
 assert.equal(calls.requests.length,0);
 assert.equal(calls.postStarts.length,0);
 assert.equal(calls.outcomes.length,0);
 assert.equal(calls.preflightFailures[0].reason,"LOCAL_SIGNING_OR_REQUEST_VALIDATION_FAILED");
});

test("exchange error response remains UNKNOWN until independent order lookup",async()=>{
 const {client,calls}=setup({fetchImpl:async()=>new Response(
  JSON.stringify({code:"1",msg:"exchange rejected",data:[{sCode:"51000",sMsg:"invalid"}]}),
  {status:200,headers:{"content-type":"application/json"}}
 )});
 const result=await client.submitApprovedIntent({intentId:"intent-exchange-error",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"EXCHANGE_REJECTION_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,1);
 assert.equal(calls.outcomes.at(-1).outcome,"UNKNOWN");
});

test("rejects a signer result without the Demo header before network access",async()=>{
 const signer={mode:"demo",writeEnabled:true,async signOrder(){return {mode:"demo",writeEnabled:true,method:"POST",path:"/api/v5/trade/order",body,headers:{...headers,"x-simulated-trading":"0"}};}};
 const {client,calls}=setup({signerOverride:signer});
 const result=await client.submitApprovedIntent({intentId:"intent-4",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"LOCAL_PREFLIGHT_FAILED_NO_EXCHANGE_REQUEST");
 assert.equal(calls.requests.length,0);
 assert.equal(calls.postStarts.length,0);
 assert.equal(calls.outcomes.length,0);
 assert.equal(calls.preflightFailures.length,1);
});


test("rejects configured leverage mismatch before consuming the durable submission claim", async () => {
 const mismatch=setup({});
 const badClient=createOkxDemoExecutionClient({
  mode:"demo",writeEnabled:true,signer:{mode:"demo",writeEnabled:true,async signOrder(){throw new Error("must_not_sign");}},
  signerAuthority:Object.freeze({trustedExecutionClient:true}),ledger:mismatch.ledger,
  getReconciledState:async()=>({mode:"demo",readOnly:true,source:"OKX_DEMO_RECONCILIATION",accountSnapshotTimestamp:now,equityUsdt:50,openPositions:[]}),
  getLeverageInfo:async()=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"3"}]}),
  policy:{...policy,capitalUsdt:50,maxLeverage:2},fetchImpl:async()=>{throw new Error("must_not_post");},clock:()=>now
 });
 await assert.rejects(()=>badClient.submitApprovedIntent({intentId:"intent-leverage-mismatch",fingerprint:"a".repeat(64)}),/LEVERAGE_CONFIGURATION_MISMATCH/);
 assert.equal(mismatch.calls.claims.length,0);
 assert.equal(mismatch.calls.requests.length,0);
});

test("rejects and cancels an oversized streamed exchange response",async()=>{
 let canceled=false;
 const stream=new ReadableStream({
  start(controller){controller.enqueue(new Uint8Array(32769));},
  cancel(){canceled=true;}
 });
 const {client,calls}=setup({fetchImpl:async()=>new Response(stream,{
  status:200,headers:{"content-type":"application/json"}
 })});
 const result=await client.submitApprovedIntent({intentId:"intent-oversized",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,1);
 assert.equal(calls.outcomes.length,1);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
 assert.equal(canceled,true);
});

test("definite pre-POST marker denial is recorded as local failure without exchange access",async()=>{
 const {client,calls}=setup({ledgerOverrides:{
  async markPostStarted(){throw new Error("APPROVAL_EXPIRED_AT_POST_BOUNDARY");}
 }});
 const result=await client.submitApprovedIntent({intentId:"intent-marker-denied",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"LOCAL_PREFLIGHT_FAILED_NO_EXCHANGE_REQUEST");
 assert.equal(calls.postStarts.length,0);
 assert.equal(calls.requests.length,0);
 assert.equal(calls.preflightFailures.length,1);
});

test("late POST acknowledgement after durable UNKNOWN recovery returns reconciliation status",async()=>{
 let reads=0;
 const {client,calls}=setup({getIntentOverride:(base)=>{reads++;return {...base,state:reads===1?"APPROVED":"UNKNOWN"};},ledgerOverrides:{
  async recordSubmissionOutcome(input){
   calls.outcomes.push(input);
   throw new Error("INTENT_NOT_SUBMITTING");
  }
 }});
 const result=await client.submitApprovedIntent({intentId:"intent-late-ack",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,1);
 assert.equal(calls.outcomes.length,2);
 assert.equal(reads,2);
});
