import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoExecutionRuntime } from "../src/okx-demo-execution-runtime.js";

test("Preview runtime serves OAuth-only routes without an execution scope while execution stays disabled",async()=>{
 const ledger=makeExecutionLedgerStub();
 const env={
  OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_ORDER_WRITES_ENABLED:"false",
  OKX_DEMO_PREVIEW_ORIGIN:"https://preview.example.test",
  OKX_DEMO_OAUTH_SCOPE_ID:"preview-google-reviewer-oauth",
  GOOGLE_REVIEWER_SUBJECTS:"preview-reviewer",
  OKX_DEMO_EXECUTION_LEDGER:{idFromName(name){return name;},get(){return ledger;}}
 };
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl:async()=>{throw new Error("NETWORK_SHOULD_NOT_RUN");}});
 const execution=await handle(new Request("https://preview.example.test/api/demo/execution/health"));
 assert.equal(execution.status,404);
 assert.equal(await execution.text(),"Not Found");
 const oauth=await handle(new Request("https://preview.example.test/auth/google/start",{headers:{"cf-connecting-ip":"203.0.113.9"}}));
 assert.equal(oauth.status,503);
 assert.deepEqual(await oauth.json(),{error:"OAUTH_UNAVAILABLE"});
});

test("Preview execution still requires an execution scope when execution is enabled",async()=>{
 await assert.rejects(()=>createOkxDemoExecutionRuntime({
  env:{
   OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"true",
   OKX_DEMO_ORDER_WRITES_ENABLED:"false",
   GOOGLE_REVIEWER_SUBJECTS:"preview-reviewer",
   OKX_DEMO_EXECUTION_LEDGER:{idFromName(name){return name;},get(){return makeExecutionLedgerStub();}}
  }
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


test("OAuth-only runtime returns authenticated true only for a valid reviewer session",async()=>{
 const ledger=makeExecutionLedgerStub();
 const expires=Date.now()+60_000;
 ledger.resolveReviewerSession=async()=>({subject:"private-reviewer-subject",absoluteExpiresAt:expires,idleExpiresAt:expires});
 ledger.touchReviewerSession=async()=>({subject:"private-reviewer-subject",absoluteExpiresAt:expires,idleExpiresAt:expires});
 const env={OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"false",OKX_DEMO_ORDER_WRITES_ENABLED:"false",OKX_DEMO_OAUTH_SCOPE_ID:"preview-google-reviewer-oauth",GOOGLE_REVIEWER_SUBJECTS:"preview-reviewer",OKX_DEMO_EXECUTION_LEDGER:{idFromName(name){return name;},get(){return ledger;}}};
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl:async()=>{throw new Error("NETWORK_SHOULD_NOT_RUN");},cryptoProvider:globalThis.crypto});
 const response=await handle(new Request("https://preview.example.test/auth/session",{headers:{cookie:`__Host-okx_reviewer_session=${"A".repeat(43)}`}}));
 assert.equal(response.status,200); assert.deepEqual(await response.json(),{authenticated:true});
});

test("OAuth-only runtime returns authenticated false when reviewer session is absent",async()=>{
 const ledger=makeExecutionLedgerStub();
 const env={OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"false",OKX_DEMO_ORDER_WRITES_ENABLED:"false",OKX_DEMO_OAUTH_SCOPE_ID:"preview-google-reviewer-oauth",GOOGLE_REVIEWER_SUBJECTS:"preview-reviewer",OKX_DEMO_EXECUTION_LEDGER:{idFromName(name){return name;},get(){return ledger;}}};
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl:async()=>{throw new Error("NETWORK_SHOULD_NOT_RUN");},cryptoProvider:globalThis.crypto});
 const response=await handle(new Request("https://preview.example.test/auth/session"));
 assert.equal(response.status,200); assert.deepEqual(await response.json(),{authenticated:false});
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

test("integrated runtime remains authenticated while Demo order writes are disabled",async()=>{
 let networkCalls=0;
 const ledger=makeExecutionLedgerStub();
 const env={
  OKX_DEMO_MODE:"demo",
  OKX_DEMO_EXECUTION_ENABLED:"true",
  OKX_DEMO_ORDER_WRITES_ENABLED:"false",
  OKX_DEMO_EXECUTION_SCOPE_ID:"preview-runtime-scope",
  OKX_DEMO_PREVIEW_ORIGIN:"https://preview.example.test",
  GOOGLE_REVIEWER_SUBJECTS:"cloudflare-access-owner",
  OKX_DEMO_ACCESS_REVIEWER_SUBJECT:"cloudflare-access-owner",
  OKX_DEMO_ACCESS_REVIEWER_EMAIL:"manhdungub@gmail.com",
  OKX_DEMO_API_KEY:"demo-key",
  OKX_DEMO_SECRET_KEY:"demo-secret",
  OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){return name;},
   get(){return ledger;}
  }
 };
 const handle=await createOkxDemoExecutionRuntime({
  env,accessIdentity:{email:"manhdungub@gmail.com"},
  fetchImpl:async()=>{networkCalls++;throw new Error("NETWORK_SHOULD_NOT_RUN");},
  cryptoProvider:globalThis.crypto
 });
 const response=await handle(new Request("https://preview.example.test/api/demo/execution/health",{
  headers:{"Cf-Access-Jwt-Assertion":"a".repeat(256)}
 }));
 assert.equal(response.status,200);
 const health=await response.json();
 assert.equal(health.mode,"demo");
 assert.equal(health.orderWritesEnabled,false);
 assert.match(health.csrfToken,/^[a-f0-9]{64}$/);
 assert.equal(networkCalls,0,"runtime initialization and authenticated health must not call OKX or Google");
});
