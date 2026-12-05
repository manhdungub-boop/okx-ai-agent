import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  createOkxDemoExecutionLedgerRpcClass,
  getOkxDemoExecutionLedgerStub,
  okxDemoExecutionObjectName
} from "../src/okx-demo-execution-durable-object.js";

async function sessionHash(secret) {
 const digest=await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode("okx-google-reviewer-session:v1:"+secret));
 return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
function sqliteStorage(db) {
 return {
  sql:{exec(query,...bindings){
   const statement=db.prepare(query);
   if(/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query))return {toArray:()=>statement.all(...bindings)};
   statement.run(...bindings);return {toArray:()=>[]};
  }},
  transactionSync(callback){
   db.exec("BEGIN IMMEDIATE");
   try{const result=callback();db.exec("COMMIT");return result;}
   catch(error){db.exec("ROLLBACK");throw error;}
  }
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
 const ctx={storage:{async setAlarm(value){alarms.push(value);},async deleteAlarm(){}}};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm"});
 await instance.alarm();
 assert.equal(calls.some(x=>x[0]==="freeze"&&x[1].reason==="MONITOR_FAILED"),true);
 assert.equal(calls.some(x=>x[0]==="defer"&&x[1].retryAfterMs===30000),true);
 assert.equal(alarms.length,1);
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
 const db=new DatabaseSync(":memory:");
 const ctx={storage:sqliteStorage(db)},env={OKX_DEMO_EXECUTION_SCOPE_ID:"scope-b",GOOGLE_REVIEWER_SUBJECTS:"verified-subject",OKX_DEMO_RECOVERY_ACCOUNT_SCOPE:"verified-demo-account-scope"};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,env);
 assert.deepEqual(calls[0],["base",ctx,env]);
 assert.equal(calls[1][0],"ledger");
 assert.equal(calls[1][1],ctx);
 assert.equal(calls[1][2].scopeId,"scope-b");
 assert.equal(calls[1][2].cryptoProvider,globalThis.crypto);
 assert.equal(calls[1][2].approvalAuthority.capability,"trusted-reviewer-boundary");
 assert.equal(calls[1][2].recoveryAccountScope,"verified-demo-account-scope");
 const sessionSecret="v".repeat(43),now=Date.now();
 await instance.createReviewerSession({sessionHash:await sessionHash(sessionSecret),subject:"verified-subject",createdAt:now,now,absoluteExpiresAt:now+60000,idleExpiresAt:now+30000});
 assert.deepEqual(await instance.createIntent({intentId:"i"}),{ok:true});
 assert.deepEqual(await instance.approveIntent({intentId:"i",sessionSecret,reviewer:"spoofed@example.test"}),{approved:true});
 assert.deepEqual(await instance.rejectIntent({intentId:"i",sessionSecret,reviewer:"spoofed@example.test"}),{rejected:true});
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
 db.close();
});


test("reviewer allowlist is rechecked when an existing session is resolved and touched",async()=>{
 const db=new DatabaseSync(":memory:");
 const ctx={storage:sqliteStorage(db)};
 const allowedEnv={OKX_DEMO_EXECUTION_SCOPE_ID:"scope-allowlist",GOOGLE_REVIEWER_SUBJECTS:"reviewer-a"};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(class {constructor(){}},class {constructor(){}});
 const allowed=new Rpc(ctx,allowedEnv);
 const secret="a".repeat(43),hash=await sessionHash(secret),now=Date.now();
 await allowed.createReviewerSession({sessionHash:hash,subject:"reviewer-a",createdAt:now,now,
  absoluteExpiresAt:now+60000,idleExpiresAt:now+30000});
 const removed=new Rpc(ctx,{...allowedEnv,GOOGLE_REVIEWER_SUBJECTS:"reviewer-b"});
 assert.equal(await removed.resolveReviewerSession({sessionHash:hash,now:now+1}),null);
 assert.equal(await removed.touchReviewerSession({sessionHash:hash,now:now+1,idleExpiresAt:now+10000}),null);
 db.close();
});

test("reviewer session touch uses the DO clock and cannot revive an idle-expired session",async()=>{
 const db=new DatabaseSync(":memory:");
 const ctx={storage:sqliteStorage(db)};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(class {constructor(){}},class {constructor(){}});
 const instance=new Rpc(ctx,{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-touch-clock",GOOGLE_REVIEWER_SUBJECTS:"reviewer-a"});
 const secret="b".repeat(43),hash=await sessionHash(secret),created=Date.now();
 await instance.createReviewerSession({sessionHash:hash,subject:"reviewer-a",createdAt:created,now:created,
  absoluteExpiresAt:created+60000,idleExpiresAt:created+20});
 await new Promise(resolve=>setTimeout(resolve,30));
 const touched=await instance.touchReviewerSession({sessionHash:hash,now:created,idleExpiresAt:created+30000});
 assert.equal(touched,null);
 db.close();
});

test("concurrent reviewer session touches never shorten the stored idle deadline",async()=>{
 const db=new DatabaseSync(":memory:");
 const ctx={storage:sqliteStorage(db)};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(class {constructor(){}},class {constructor(){}});
 const instance=new Rpc(ctx,{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-touch-monotonic",GOOGLE_REVIEWER_SUBJECTS:"reviewer-a"});
 const secret="c".repeat(43),hash=await sessionHash(secret),now=Date.now();
 await instance.createReviewerSession({sessionHash:hash,subject:"reviewer-a",createdAt:now,now,
  absoluteExpiresAt:now+120000,idleExpiresAt:now+1000});
 const [first,second]=await Promise.all([
  instance.touchReviewerSession({sessionHash:hash,now,idleExpiresAt:now+10000}),
  instance.touchReviewerSession({sessionHash:hash,now:now+1,idleExpiresAt:now+20000})
 ]);
 const stored=db.prepare("SELECT idle_expires_at FROM okx_demo_reviewer_sessions WHERE session_hash=?").get(hash);
 assert.ok(stored.idle_expires_at>=Math.max(first.idleExpiresAt,second.idleExpiresAt));
 assert.ok(stored.idle_expires_at<=now+120000);
 db.close();
});

test("bounded storage maintenance prunes expired OAuth transactions and absolute-expired sessions only",async()=>{
 const db=new DatabaseSync(":memory:");
 const ctx={storage:sqliteStorage(db)};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(class {constructor(){}},class {constructor(){}});
 const instance=new Rpc(ctx,{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-prune",GOOGLE_REVIEWER_SUBJECTS:"reviewer-a"});
 const now=Date.now();
 await instance.createOAuthTransaction({stateHash:"9".repeat(64),cookieHash:"a".repeat(64),
  nonce:"nonce-schema-init",codeVerifier:"y".repeat(43),
  redirectUri:"https://preview.example.test/callback",now,expiresAt:now+300000});
 const expiredHash="1".repeat(64),liveHash="2".repeat(64);
 db.prepare("INSERT INTO okx_demo_oauth_transactions (state_hash,cookie_hash,nonce,code_verifier,redirect_uri,expires_at) VALUES (?,?,?,?,?,?)")
  .run(expiredHash,"3".repeat(64),"nonce-expired","v".repeat(43),"https://preview.example.test/callback",now-1);
 db.prepare("INSERT INTO okx_demo_oauth_transactions (state_hash,cookie_hash,nonce,code_verifier,redirect_uri,expires_at) VALUES (?,?,?,?,?,?)")
  .run(liveHash,"4".repeat(64),"nonce-live","w".repeat(43),"https://preview.example.test/callback",now+60000);
 db.prepare("INSERT INTO okx_demo_reviewer_sessions (session_hash,subject,created_at,absolute_expires_at,idle_expires_at,revoked_at) VALUES (?,?,?,?,?,NULL)")
  .run("5".repeat(64),"reviewer-a",now-100000,now-1,now-1);
 db.prepare("INSERT INTO okx_demo_reviewer_sessions (session_hash,subject,created_at,absolute_expires_at,idle_expires_at,revoked_at) VALUES (?,?,?,?,?,NULL)")
  .run("6".repeat(64),"reviewer-a",now-1000,now+60000,now-1);
 await instance.createOAuthTransaction({stateHash:"7".repeat(64),cookieHash:"8".repeat(64),
  nonce:"nonce-new-transaction",codeVerifier:"x".repeat(43),
  redirectUri:"https://preview.example.test/callback",now,expiresAt:now+300000});
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_demo_oauth_transactions WHERE state_hash=?").get(expiredHash).count,0);
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_demo_oauth_transactions WHERE state_hash=?").get(liveHash).count,1);
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_demo_reviewer_sessions WHERE session_hash=?").get("5".repeat(64)).count,0);
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_demo_reviewer_sessions WHERE session_hash=?").get("6".repeat(64)).count,1);
 db.close();
});

test("Durable Object alarm freezes and retries a due intent using the real SQLite execution ledger",async()=>{
 const db=new DatabaseSync(":memory:");
 const alarms=[];
 const storage={
  sql:{exec(query,...bindings){
   const statement=db.prepare(query);
   if(/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return {toArray:()=>statement.all(...bindings)};
   statement.run(...bindings);
   return {toArray:()=>[]};
  }},
  transactionSync(callback){
   db.exec("BEGIN IMMEDIATE");
   try{const value=callback();db.exec("COMMIT");return value;}
   catch(error){db.exec("ROLLBACK");throw error;}
  },
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 };
 const ctx={storage};
 const now=Date.now();
 const policy={maxAggregateExposureUsdt:50,maxConcurrentPositions:3,maxSnapshotAgeMs:10000};
 const orderBody={
  instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"cl-do-sqlite-1",
  side:"buy",ordType:"limit",px:"20000",sz:"1",
  attachAlgoOrds:[{attachAlgoClOrdId:"algo-do-sqlite-1",tpTriggerPx:"22000",
   tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"19000",
   slTriggerPxType:"mark",slOrdPx:"-1"}]
 };
 const proposal={
  mode:"demo",product:"SWAP",marginMode:"isolated",orderType:"limit",direction:"long",
  accountScopeId:"scope-do-sqlite",instrumentId:"BTC-USDT-SWAP",notionalUsdt:20,
  contractValue:"0.0001",clientOrderId:"cl-do-sqlite-1",algoClientOrderId:"algo-do-sqlite-1",
  positionMode:"net_mode",posSide:"net",side:"long",sz:"1",px:"20000",
  tpTriggerPx:"22000",slTriggerPx:"19000",triggerPxType:"mark",
  orderBodyJson:JSON.stringify(orderBody)
 };
 const env={
  OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-do-sqlite",
  GOOGLE_OAUTH_CLIENT_ID:"preview-reviewer.apps.googleusercontent.com",
  GOOGLE_REVIEWER_SUBJECTS:"reviewer-subject"
 };
 class DurableObjectBase {constructor(){}}
 const Rpc=createOkxDemoExecutionLedgerRpcClass(DurableObjectBase);
 const instance=new Rpc(ctx,env);
 try{
  const created=await instance.createIntent({
   intentId:"intent-do-sqlite",proposal,
   riskDecision:{approved:true,policy,snapshot:{observedAt:now,openPositions:[]}},
   now,expiresAt:now+60000
  });
  assert.equal(created.state,"AWAITING_APPROVAL");
  const sessionSecret="w".repeat(43);
  await instance.createReviewerSession({sessionHash:await sessionHash(sessionSecret),subject:"reviewer-subject",createdAt:now,now,absoluteExpiresAt:now+60000,idleExpiresAt:now+30000});
  await instance.approveIntent({
   intentId:"intent-do-sqlite",fingerprint:created.fingerprint,
   confirmationPhrase:"APPROVE intent-do-sqlite",sessionSecret,now:now+1
  });
  await instance.claimSubmission({
   intentId:"intent-do-sqlite",fingerprint:created.fingerprint,
   reconciledState:{observedAt:now+2,openPositions:[]},policy,now:now+2
  });
  await instance.recordSubmissionOutcome({intentId:"intent-do-sqlite",outcome:"UNKNOWN",now:now+3});
  assert.equal(instance.ledger.getIntent("intent-do-sqlite").state,"UNKNOWN");
  storage.sql.exec("UPDATE okx_demo_execution_intents SET next_reconcile_at=? WHERE intent_id=?",
   Date.now()-1,"intent-do-sqlite");
  await instance.alarm();
  assert.equal((await instance.getFreeze()).frozen,true);
  const events=await instance.getEvents("intent-do-sqlite");
  assert.equal(events.some(event=>event.event_type==="SCOPE_FROZEN"),true);
  assert.equal(events.some(event=>event.event_type==="RECONCILIATION_DEFERRED"),true);
  assert.equal(alarms.some(value=>typeof value==="number"&&value>Date.now()),true);
 }finally{
  db.close();
 }
});


test("OAuth start admission is atomically capped per client and isolates buckets",async()=>{
 const db=new DatabaseSync(":memory:");
 const now=1_800_000_000_000;
 const bucketA="a".repeat(64),bucketB="b".repeat(64);
 const Rpc=createOkxDemoExecutionLedgerRpcClass(class {constructor(){}},class {constructor(){}});
 const instance=new Rpc({storage:sqliteStorage(db)},{OKX_DEMO_EXECUTION_SCOPE_ID:"scope-oauth-admission"});
 for(let index=0;index<5;index+=1){
  assert.deepEqual(await instance.admitOAuthStart({now,bucket:bucketA}),{allowed:true,retryAt:now+600000});
 }
 assert.deepEqual(await instance.admitOAuthStart({now,bucket:bucketA}),{allowed:false,retryAt:now+600000});
 assert.deepEqual(await instance.admitOAuthStart({now,bucket:bucketB}),{allowed:true,retryAt:now+600000});
 assert.deepEqual(await instance.admitOAuthStart({now:now+600000,bucket:bucketA}),{allowed:true,retryAt:now+1200000});
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_demo_oauth_start_admission").get().count,1);
 db.close();
});



test("history recovery RPC derives reviewer principal from the verified allowlisted session",async()=>{
 const db=new DatabaseSync(":memory:");
 const calls=[];
 class DurableObjectBase {constructor(){}}
 class Ledger {
  constructor(ctx,config){this.authority=config.approvalAuthority;}
  createHistoryRecoveryApprovalTicket(input){calls.push(["create",input]);return {created:true};}
  approveHistoryRecoveryTicket(input){calls.push(["approve",input]);return {approved:true};}
  commitApprovedHistoryRecovery(input){calls.push(["commit",input]);return {committed:true};}
  getHistoryRecoveryApprovalTicket(id){return {ticketId:id};}
  getHistoryRecoveryAttestationByIdempotencyKey(key){return {idempotencyKey:key};}
 }
 const ctx={storage:sqliteStorage(db)};
 const env={OKX_DEMO_EXECUTION_SCOPE_ID:"scope-recovery-rpc",GOOGLE_REVIEWER_SUBJECTS:"verified-reviewer-subject"};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(DurableObjectBase,Ledger);
 const instance=new Rpc(ctx,env);
 const secret="r".repeat(43),now=Date.now();
 await instance.createReviewerSession({sessionHash:await sessionHash(secret),
  subject:"verified-reviewer-subject",createdAt:now,now,
  absoluteExpiresAt:now+60000,idleExpiresAt:now+30000});
 assert.deepEqual(await instance.createHistoryRecoveryApprovalTicket({
  ticketId:"recovery-ticket-0001",authority:{forged:true}
 }),{created:true});
 assert.deepEqual(await instance.approveHistoryRecoveryTicket({
  ticketId:"recovery-ticket-0001",sessionSecret:secret,
  principal:{subject:"attacker",roles:["reviewer"]}
 }),{approved:true});
 assert.deepEqual(await instance.commitApprovedHistoryRecovery({
  ticketId:"recovery-ticket-0001",sessionSecret:secret,
  principal:{subject:"attacker",roles:["reviewer"]}
 }),{committed:true});
 const create=calls.find(call=>call[0]==="create")[1];
 const approve=calls.find(call=>call[0]==="approve")[1];
 const commit=calls.find(call=>call[0]==="commit")[1];
 assert.equal(create.authority.capability,"trusted-reviewer-boundary");
 assert.equal(approve.principal.subject,"verified-reviewer-subject");
 assert.deepEqual(approve.principal.roles,["reviewer"]);
 assert.equal(approve.authority.capability,"trusted-reviewer-boundary");
 assert.equal("sessionSecret" in approve,false);
 assert.equal(commit.principal.subject,"verified-reviewer-subject");
 assert.equal(commit.authority.capability,"trusted-reviewer-boundary");
 assert.equal("sessionSecret" in commit,false);
 assert.deepEqual(await instance.getHistoryRecoveryApprovalTicket("ticket-a"),{ticketId:"ticket-a"});
 assert.deepEqual(await instance.getHistoryRecoveryAttestationByIdempotencyKey("key-a"),{idempotencyKey:"key-a"});
 db.close();
});
