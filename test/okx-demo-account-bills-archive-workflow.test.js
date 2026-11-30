import test from "node:test";
import assert from "node:assert/strict";
import { runOkxDemoAccountBillsArchiveWorkflow } from "../src/okx-demo-account-bills-archive-workflow.js";

const NOW=Date.UTC(2026,10,30,0,0,0);
function setup({requestResult="false",status="ongoing"}={}) {
  let state=null, requests=0, checks=0;
  let dailyRequests=0;
  const stateStore={get:async()=>state,save:async value=>{state=value;},claimDailyRequest:async({maxRequests})=>{if(dailyRequests>=maxRequests)return false;dailyRequests++;return true;}};
  const accountClient={
    requestAccountBillsHistoryArchive:async()=>{requests++;return {mode:"demo",readOnly:true,data:[{result:requestResult,ts:String(NOW)}]};},
    getAccountBillsHistoryArchive:async()=>{checks++;return {mode:"demo",readOnly:true,data:[{state:status,...(status==="finished"?{fileHref:"https://download.example/archive.csv"}:{})}]};}
  };
  return {stateStore,accountClient,counts:()=>({requests,checks}),getState:()=>state};
}

test("submits one immutable Demo quarterly archive request and records generation wait",async()=>{
  const s=setup();
  const result=await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW});
  assert.equal(result.state,"GENERATING");
  assert.equal(result.checkAfter,NOW+7200000);
  assert.equal(s.counts().requests,1);
  const again=await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW+1000});
  assert.equal(again.requested,false);
  assert.equal(s.counts().requests,1);
});

test("does not poll before the documented generation window",async()=>{
  const s=setup();
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW});
  const result=await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW+7199999});
  assert.equal(result.waiting,true);
  assert.equal(s.counts().checks,0);
});

test("polls after two hours and persists READY without persisting expiring download URL",async()=>{
  const s=setup({status:"finished"});
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW});
  const result=await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW+7200000});
  assert.equal(result.state,"READY");
  assert.equal(result.fileHref,"https://download.example/archive.csv");
  assert.equal("fileHref" in s.getState(),false);
  const refreshed=await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW+7200001});
  assert.equal(refreshed.state,"READY");
  assert.equal(refreshed.fileHref,"https://download.example/archive.csv");
  assert.equal(s.counts().checks,2);
  assert.equal("fileHref" in s.getState(),false);
});

test("retries failed requests only with explicit approval and after cooldown",async()=>{
  const s=setup({status:"failed"});
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW});
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW+7200000});
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW+7200001}),/ARCHIVE_RETRY_REQUIRES_EXPLICIT_APPROVAL/);
  const result=await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",retryFailed:true,clock:()=>NOW+30*24*60*60*1000});
  assert.equal(result.requested,true);
  assert.equal(s.counts().requests,2);
});

test("fails closed for Live mode, missing request, changed target and current quarter",async()=>{
  const s=setup();
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"live",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW}),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW}),/ARCHIVE_REQUEST_REQUIRED/);
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW});
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q2",clock:()=>NOW+1}),/ARCHIVE_TARGET_IMMUTABLE/);
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2026,quarter:"Q4",clock:()=>NOW}),/CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE/);
});

test("requires durable store and rejects malformed exchange envelopes",async()=>{
  const s=setup();
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,year:2024,quarter:"Q3",clock:()=>NOW}),/ARCHIVE_WORKFLOW_DEPENDENCIES_REQUIRED/);
  const bad={...s.accountClient,requestAccountBillsHistoryArchive:async()=>({mode:"live",readOnly:false,data:[]})};
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:bad,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW}),/ARCHIVE_REQUEST_ENVELOPE_INVALID/);
});


test("does not regress a READY archive when the exchange status is no longer finished", async () => {
  const s=setup({status:"finished"});
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",clock:()=>NOW});
  await runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW+7200000});
  s.accountClient.getAccountBillsHistoryArchive=async()=>({mode:"demo",readOnly:true,data:[{state:"ongoing"}]});
  await assert.rejects(()=>runOkxDemoAccountBillsArchiveWorkflow({mode:"demo",accountClient:s.accountClient,stateStore:s.stateStore,year:2024,quarter:"Q3",action:"check",clock:()=>NOW+7200001}),/ARCHIVE_READY_STATUS_REGRESSED/);
  assert.equal(s.getState().state,"READY");
});
