import test from "node:test";
import assert from "node:assert/strict";
import {
  createOkxDemoExecutionLedgerRpcClass,
  getOkxDemoExecutionLedgerStub,
  okxDemoExecutionObjectName
} from "../src/okx-demo-execution-durable-object.js";


function storageWithAlarms(alarms) {
 const values=new Map();
 return {
  async get(key){return values.get(key);},
  async put(key,value){values.set(key,value);},
  async delete(key){values.delete(key);},
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 };
}

test("execution scope maps deterministically to one stable non-secret DO name",()=>{
 assert.equal(okxDemoExecutionObjectName("demo-scope-1"),"okx-demo-execution-v1:demo-scope-1");
 assert.equal(okxDemoExecutionObjectName("demo-scope-1"),okxDemoExecutionObjectName("demo-scope-1"));
 assert.throws(()=>okxDemoExecutionObjectName(""),/INVALID_EXECUTION_SCOPE/);
});

test("all callers for a configured account scope resolve the same Durable Object stub",()=>{
 const names=[];
 const stub={kind:"single-scope"};
 const namespace={
  idFromName(name){names.push(name);return "id:"+name;},
  get(id){assert.equal(id,"id:okx-demo-execution-v1:scope-a");return stub;}
 };
 const env={OKX_DEMO_EXECUTION_SCOPE_ID:"scope-a",OKX_DEMO_EXECUTION_LEDGER:namespace};
 assert.equal(getOkxDemoExecutionLedgerStub(env),stub);
 assert.equal(getOkxDemoExecutionLedgerStub(env),stub);
 assert.deepEqual(names,["okx-demo-execution-v1:scope-a","okx-demo-execution-v1:scope-a"]);
 assert.throws(()=>getOkxDemoExecutionLedgerStub({}),/EXECUTION_LEDGER_BINDING_REQUIRED/);
});


test("RPC adapter schedules a durable alarm after a submission claim",async()=>{
 const alarms=[];
 class Base { constructor(){} }
 class Ledger {
  constructor(){ }
  claimSubmission(){return {claimed:true};}
  getNextReconciliationAt(){return Date.now()+5000;}
 }
 const ctx={storage:{
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 }};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm"});
 const result=await instance.claimSubmission({intentId:"i"});
 assert.deepEqual(result,{claimed:true});
 assert.equal(alarms.length,1);
 assert.equal(typeof alarms[0],"number");
 assert.ok(alarms[0]>Date.now());
});


test("alarm freezes due intents when Demo credentials are unavailable and applies retry backoff",async()=>{
 const calls=[],alarms=[];
 class Base { constructor(){} }
 class Ledger {
  constructor(){}
  listReconciliationCandidates(input){calls.push(["list",input]);return [{intentId:"intent-a"}];}
  freezeScope(input){calls.push(["freeze",input]);return {frozen:true};}
  deferReconciliation(input){calls.push(["defer",input]);return {nextReconcileAt:input.now+input.retryAfterMs};}
  getNextReconciliationAt(){return Date.now()+30000;}
 }
 const ctx={storage:storageWithAlarms(alarms)};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm"});
 await instance.alarm();
 assert.equal(calls.some(x=>x[0]==="freeze"&&x[1].reason==="MONITOR_FAILED"),true);
 assert.equal(calls.some(x=>x[0]==="defer"&&x[1].retryAfterMs===30000),true);
 assert.equal(alarms.length,2);
});


test("alarm propagates failure when durable fallback cannot enumerate candidates",async()=>{
 const alarms=[];
 class Base { constructor(){} }
 class Ledger {
  constructor(){}
  listReconciliationCandidates(){throw new Error("durable storage unavailable");}
  createIntent(){return {created:true};}
  claimSubmission(){return {claimed:true};}
  getNextReconciliationAt(){return null;}
 }
 const ctx={storage:storageWithAlarms(alarms)};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_MODE:"invalid-mode",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm-failure"});
 await assert.rejects(()=>instance.alarm(),/EXECUTION_MONITOR_FAIL_CLOSED/);
 // The independent durable latch blocks new proposals/submissions even though
 // SQL candidate enumeration failed and no per-intent freeze could be written.
 await assert.rejects(()=>instance.createIntent({intentId:"new-entry"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 await assert.rejects(()=>instance.claimSubmission({intentId:"new-entry"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 // A fresh DO instance reads the same persisted latch after a restart.
 const restarted=new Rpc(ctx,{OKX_DEMO_MODE:"invalid-mode",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm-failure"});
 await assert.rejects(()=>restarted.createIntent({intentId:"after-restart"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 assert.equal(alarms.length,1);
 assert.equal(typeof alarms[0],"number");
 assert.ok(alarms[0]>Date.now());
});

test("monitor freeze write failure still blocks entries and survives DO restart",async()=>{
 const alarms=[];
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  listReconciliationCandidates(){return [{intentId:"intent-open"}];}
  freezeScope(){throw new Error("SQL freeze write failed");}
  getNextReconciliationAt(){return null;}
  createIntent(){return {created:true};}
 }
 const ctx={storage:storageWithAlarms(alarms)};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_MODE:"invalid-mode",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-freeze-failure"});
 await assert.rejects(()=>instance.alarm(),/EXECUTION_MONITOR_FAIL_CLOSED/);
 await assert.rejects(()=>instance.createIntent({intentId:"blocked"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 const restarted=new Rpc(ctx,{OKX_DEMO_MODE:"invalid-mode",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-freeze-failure"});
 await assert.rejects(()=>restarted.createIntent({intentId:"blocked-after-restart"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
});

test("approval RPC fails closed when Google OIDC is not configured",async()=>{
 const calls=[];
 class Base {constructor(){}}
 class Ledger {constructor(){} approveIntent(input){calls.push(input);return {approved:true};} rejectIntent(input){calls.push(input);return {rejected:true};}}
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage:{}},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-no-access"});
 await assert.rejects(()=>instance.approveIntent({intentId:"i",idToken:"forged",reviewer:"attacker"}),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/);
 assert.equal(calls.length,0);
});

test("RPC adapter fixes the scope from trusted Worker environment and delegates only ledger methods",async()=>{
 const calls=[];
 class Base { constructor(ctx,env){calls.push(["base",ctx,env]);} }
 class Ledger {
  constructor(ctx,config){calls.push(["ledger",ctx,config]);}
  createIntent(x){calls.push(["createIntent",x]);return {ok:true};}
  approveIntent(x){calls.push(["approveIntent",x]);return {approved:true};}
  rejectIntent(x){calls.push(["rejectIntent",x]);return {rejected:true};}
  claimSubmission(x){calls.push(["claimSubmission",x]);return {claimed:true};}
  recordSubmissionOutcome(x){calls.push(["outcome",x]);return {ok:true};}
  recordReconciliation(x){calls.push(["reconcile",x]);return {ok:true};}
  freezeScope(x){calls.push(["freeze",x]);return {frozen:true};}
  deferReconciliation(x){calls.push(["defer",x]);return {nextReconcileAt:2};}
  getNextReconciliationAt(){return null;}
  recoverAbandonedSubmissions(x){calls.push(["recover",x]);return 1;}
  listReconciliationCandidates(x){calls.push(["listDue",x]);return [{intentId:"i"}];}
  getIntent(x){return x;}
  getEvents(x){return [x];}
  getReconciliations(x){return [{observationId:x}];}
  getFreeze(){return {frozen:false};}
 }
 const ctx={storage:"sqlite"},env={OKX_DEMO_EXECUTION_SCOPE_ID:"scope-b",GOOGLE_OAUTH_CLIENT_ID:"okx-preview-client-id.apps.googleusercontent.com",GOOGLE_REVIEWER_SUBJECTS:"verified-subject"};
 const googleFactory=({clientId,allowedSubjects})=>{
  assert.equal(clientId,"okx-preview-client-id.apps.googleusercontent.com");
  assert.deepEqual(allowedSubjects,["verified-subject"]);
  return async request=>{
   assert.equal(request.headers.get("Authorization"),"Bearer verified-test-token");
   return {subject:"verified-subject",roles:["reviewer"]};
  };
 };
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger,googleFactory);
 const instance=new Rpc(ctx,env);
 assert.deepEqual(calls[0],["base",ctx,env]);
 assert.equal(calls[1][0],"ledger");
 assert.equal(calls[1][1],ctx);
 assert.equal(calls[1][2].scopeId,"scope-b");
 assert.equal(calls[1][2].cryptoProvider,globalThis.crypto);
 assert.equal(calls[1][2].approvalAuthority.capability,"trusted-reviewer-boundary");
 assert.deepEqual(await instance.createIntent({intentId:"i"}),{ok:true});
 assert.deepEqual(await instance.approveIntent({intentId:"i",idToken:"verified-test-token",reviewer:"spoofed@example.test"}),{approved:true});
 assert.deepEqual(await instance.rejectIntent({intentId:"i",idToken:"verified-test-token",reviewer:"spoofed@example.test"}),{rejected:true});
 assert.equal(calls.find(x=>x[0]==="approveIntent")[1].reviewer,"verified-subject");
 assert.equal(calls.find(x=>x[0]==="rejectIntent")[1].reviewer,"verified-subject");
 assert.equal(calls.find(x=>x[0]==="approveIntent")[1].authority.capability,"trusted-reviewer-boundary");
 assert.deepEqual(await instance.claimSubmission({intentId:"i"}),{claimed:true});
 assert.equal(await instance.recoverAbandonedSubmissions({now:1}),1);
 assert.deepEqual(await instance.listReconciliationCandidates({now:1}),[{intentId:"i"}]);
 assert.deepEqual(await instance.freezeScope({intentId:"i",reason:"MONITOR_FAILED"}),{frozen:true});
 assert.deepEqual(await instance.deferReconciliation({intentId:"i",reason:"ORDER_LOOKUP_NOT_FOUND"}),{nextReconcileAt:2});
 assert.equal(await instance.getIntent("i"),"i");
 assert.deepEqual(await instance.getEvents("i"),["i"]);
 assert.deepEqual(await instance.getReconciliations("i"),[{observationId:"i"}]);
 assert.deepEqual(await instance.getFreeze(),{frozen:false});
 assert.throws(()=>new Rpc(ctx,{}),/INVALID_EXECUTION_SCOPE/);
});


test("durable pre-POST marker refuses to cross the exchange write boundary after monitor failure",async()=>{
 const calls=[];
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  markPostStarted(input){calls.push(input);return {marked:true};}
  getNextReconciliationAt(){return null;}
 }
 const storage={
  async get(key){
   assert.equal(key,"okx-demo-execution-monitor-failure-v1");
   return {reason:"MONITOR_FAILED",failedAt:123};
  },
  async setAlarm(){},
  async deleteAlarm(){}
 };
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-pre-post-fail-closed"});
 await assert.rejects(
  ()=>instance.markPostStarted({intentId:"intent-a",now:456}),
  /EXECUTION_MONITOR_FAIL_CLOSED/
 );
 assert.deepEqual(calls,[]);
});

test("scheduled monitor failures persist a fail-closed latch and recovery alarm",async()=>{
 const alarms=[],calls=[];
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  listReconciliationCandidates(input){calls.push(["list",input]);return [{intentId:"intent-a"}];}
  freezeScope(input){calls.push(["freeze",input]);return {frozen:true};}
  deferReconciliation(input){calls.push(["defer",input]);return {nextReconcileAt:input.now+input.retryAfterMs};}
  getNextReconciliationAt(){return null;}
  createIntent(){return {created:true};}
 }
 const storage=storageWithAlarms(alarms);
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-scheduled-failure"});
 const result=await instance.recordScheduledMonitorFailure();
 assert.equal(result.frozen,true);
 assert.equal(alarms.length,1);
 assert.equal(typeof alarms[0],"number");
 assert.equal(calls.some(x=>x[0]==="freeze"&&x[1].intentId==="intent-a"),true);
 const restarted=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-scheduled-failure"});
 await assert.rejects(()=>restarted.createIntent({intentId:"blocked"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
});

test("monitor-health storage read failure sets a recovery alarm and keeps entries blocked",async()=>{
 const alarms=[],values=new Map();let failFirstRead=true;
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  createIntent(){return {created:true};}
  getNextReconciliationAt(){return null;}
 }
 const storage={
  async get(key){if(failFirstRead){failFirstRead=false;throw new Error("transient storage read");}return values.get(key);},
  async put(key,value){values.set(key,value);},
  async delete(key){values.delete(key);},
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 };
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage},{OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-read-failure"});
 await assert.rejects(()=>instance.createIntent({intentId:"blocked"}),/EXECUTION_MONITOR_HEALTH_UNVERIFIED/);
 assert.equal(alarms.length,1);
 assert.equal(typeof alarms[0],"number");
 await assert.rejects(()=>instance.claimSubmission({intentId:"blocked"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
});

test("restarted scope preserves the persisted monitor-failure recovery alarm",async()=>{
 const alarms=[],values=new Map();
 const storage={
  async get(key){return values.get(key);},
  async put(key,value){values.set(key,value);},
  async delete(key){values.delete(key);},
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 };
 values.set("okx-demo-execution-monitor-failure-v1",{reason:"MONITOR_FAILED",failedAt:123});
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  listReconciliationCandidates(){return[];}
  getNextReconciliationAt(){return null;}
 }
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const restarted=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-persisted-recovery"});
 await restarted.listReconciliationCandidates({now:456});
 assert.equal(alarms.length,1);
 assert.equal(typeof alarms[0],"number");
 assert.notEqual(alarms[0],"deleted");
});

test("SQL-wide monitor freeze survives restart when independent DO latch write fails",async()=>{
 const alarms=[];let frozen=false;
 const storage={
  async get(){return undefined;},
  async put(){throw new Error("DO storage write unavailable");},
  async setAlarm(value){alarms.push(value);},
  async delete(){},
  async deleteAlarm(){}
 };
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  freezeScopeForMonitorFailure(){frozen=true;return {frozen:true,reason:"MONITOR_FAILED"};}
  listReconciliationCandidates(){return[];}
  getFreeze(){return {frozen,reason:frozen?"MONITOR_FAILED":null};}
  getNextReconciliationAt(){return null;}
  createIntent(){return {created:true};}
 }
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-latch-write-failed"});
 await assert.rejects(()=>instance.alarm(),/EXECUTION_MONITOR_FAIL_CLOSED/);
 await assert.rejects(()=>instance.createIntent({intentId:"blocked-memory"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 const restarted=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-latch-write-failed"});
 await assert.rejects(()=>restarted.createIntent({intentId:"blocked-after-restart"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 assert.equal(frozen,true);
 assert.equal(alarms.length,1);
 assert.ok(alarms[0]>Date.now());
});

test("scheduled monitor failure persists SQL fallback and alarm when DO latch write fails",async()=>{
 const alarms=[];let frozen=false;
 const storage={
  async get(){return undefined;},
  async put(){throw new Error("DO storage write unavailable");},
  async setAlarm(value){alarms.push(value);},
  async delete(){},
  async deleteAlarm(){}
 };
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  freezeScopeForMonitorFailure(){frozen=true;return {frozen:true,reason:"MONITOR_FAILED"};}
  listReconciliationCandidates(){return[];}
  getFreeze(){return {frozen,reason:frozen?"MONITOR_FAILED":null};}
  getNextReconciliationAt(){return null;}
  createIntent(){return {created:true};}
 }
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-scheduled-latch-failed"});
 await assert.rejects(()=>instance.recordScheduledMonitorFailure(),/MONITOR_FAILURE_RECOVERY_INCOMPLETE/);
 const restarted=new Rpc({storage},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-scheduled-latch-failed"});
 await assert.rejects(()=>restarted.createIntent({intentId:"blocked-after-restart"}),/EXECUTION_MONITOR_FAIL_CLOSED/);
 assert.equal(frozen,true);
 assert.equal(alarms.length,1);
});
