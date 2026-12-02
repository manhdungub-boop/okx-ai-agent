import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoExecutionRuntime } from "../src/okx-demo-execution-runtime.js";

test("Preview execution runtime keeps the master execution flag mandatory",async()=>{
 await assert.rejects(()=>createOkxDemoExecutionRuntime({
  env:{OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"false",OKX_DEMO_ORDER_WRITES_ENABLED:"false"}
 }),/DEMO_EXECUTION_FEATURE_FLAG_REQUIRED/);
});

test("Preview runtime can initialize its reviewer OAuth boundary while order writes remain disabled",async()=>{
 await assert.rejects(()=>createOkxDemoExecutionRuntime({
  env:{OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_ORDER_WRITES_ENABLED:"false"}
 }),/PREVIEW_EXECUTION_CONFIGURATION_REQUIRED/);
});

test("Preview execution runtime refuses incomplete credentials and reviewer configuration before network or DO access",async()=>{
 let touched=0;
 const env={OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_ORDER_WRITES_ENABLED:"true"};
 await assert.rejects(()=>createOkxDemoExecutionRuntime({
  env,fetchImpl:async()=>{touched++;throw new Error("NETWORK_SHOULD_NOT_RUN");},
  cryptoProvider:globalThis.crypto
 }),/PREVIEW_EXECUTION_CONFIGURATION_REQUIRED/);
 assert.equal(touched,0);
});


function makeExecutionLedgerStub() {
 return {
  async createOAuthTransaction(){return true;},
  async consumeOAuthTransaction(){return null;},
  async createReviewerSession(){return true;},
  async resolveReviewerSession(){return null;},
  async touchReviewerSession(){return null;},
  async revokeReviewerSession(){return true;},
  async admitOAuthStart(){return {allowed:false};},
  async approveIntent(){return {approved:false};},
  async rejectIntent(){return {rejected:false};},
  async getIntent(){return null;},
  async getEvents(){return [];},
  async claimSubmission(){return {claimed:false};},
  async recordSubmissionOutcome(){return true;},
  async recordReconciliation(){return true;},
  async freezeScope(){return true;},
  async deferReconciliation(){return true;},
  async createIntent(){return {created:false};},
  async getInitialEquityBaseline(){return null;},
  async getRiskMetrics(){return {readOnly:true,source:"OKX_DEMO_DURABLE_STRATEGY_LEDGER",currentEquityUsdt:1000,equitySnapshotAt:1,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0};}
 };
}

test("integrated runtime keeps every execution route at 404 when the separate order-write flag is false",async()=>{
 let networkCalls=0;
 const ledger=makeExecutionLedgerStub();
 const env={
  OKX_DEMO_MODE:"demo",
  OKX_DEMO_EXECUTION_ENABLED:"true",
  OKX_DEMO_ORDER_WRITES_ENABLED:"false",
  OKX_DEMO_EXECUTION_SCOPE_ID:"preview-runtime-scope",
  OKX_DEMO_PREVIEW_ORIGIN:"https://preview.example.test",
  GOOGLE_REVIEWER_SUBJECTS:"preview-reviewer-subject",
  GOOGLE_OAUTH_CLIENT_ID:"preview-client-id.apps.googleusercontent.com",
  GOOGLE_OAUTH_CLIENT_SECRET:"preview-client-secret",
  OKX_DEMO_API_KEY:"demo-key",
  OKX_DEMO_SECRET_KEY:"demo-secret",
  OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){return name;},
   get(){return ledger;}
  }
 };
 const handle=await createOkxDemoExecutionRuntime({
  env,
  fetchImpl:async()=>{networkCalls++;throw new Error("NETWORK_SHOULD_NOT_RUN");},
  cryptoProvider:globalThis.crypto
 });
 for(const [path,method] of [
  ["/api/demo/execution/health","GET"],
  ["/api/demo/execution/proposals","POST"],
  ["/api/demo/execution/intents/demo-intent/submit","POST"]
 ]) {
  const response=await handle(new Request("https://preview.example.test"+path,{
   method,
   headers:method==="POST"?{"content-type":"application/json",origin:"https://preview.example.test"}:{}
   ,body:method==="POST"?"{}":undefined
  }));
  assert.equal(response.status,404,path+" must remain unavailable when order writes are disabled");
 }
 assert.equal(networkCalls,0,"disabled execution routes must not call OKX or Google");
});
