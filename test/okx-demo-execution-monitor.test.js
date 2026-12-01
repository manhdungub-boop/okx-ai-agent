import test from "node:test";
import assert from "node:assert/strict";
import {runOkxDemoExecutionMonitor} from "../src/okx-demo-execution-monitor.js";
const now=1800000000000;
test("runs due reconciliations sequentially within a bounded batch and never writes orders",async()=>{
 const calls=[];
 const result=await runOkxDemoExecutionMonitor({
  mode:"demo",clock:()=>now,batchSize:2,
  ledger:{async listReconciliationCandidates(input){calls.push(["list",input]);return [
   {intentId:"a",state:"UNKNOWN"},{intentId:"b",state:"ACKNOWLEDGED"}
  ];}},
  reconciler:{async reconcileIntent(id){calls.push(["reconcile",id]);return {status:"RECONCILED",intentId:id};}}
 });
 assert.equal(result.status,"RECONCILED");
 assert.equal(result.readOnly,true);
 assert.equal(result.exchangeOrderWrites,false);
 assert.equal(result.checked,2);
 assert.deepEqual(calls,[
  ["list",{now,limit:2,submissionTimeoutMs:15000}],
  ["reconcile","a"],["reconcile","b"]
 ]);
});
test("does not invoke reconciler when there are no due candidates",async()=>{
 let reconciled=0;
 const result=await runOkxDemoExecutionMonitor({
  mode:"demo",clock:()=>now,ledger:{async listReconciliationCandidates(){return[];}},
  reconciler:{async reconcileIntent(){reconciled++;}}
 });
 assert.equal(result.status,"NOT_DUE");
 assert.equal(reconciled,0);
});
test("reports monitor failures without attempting an exchange write",async()=>{
 const result=await runOkxDemoExecutionMonitor({
  mode:"demo",clock:()=>now,ledger:{async listReconciliationCandidates(){return[{intentId:"a"}];}},
  reconciler:{async reconcileIntent(){throw new Error("network error");}}
 });
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.results[0].intentId,"a");
 assert.equal(result.exchangeOrderWrites,false);
});
test("fails closed for Live mode and invalid batch limits",async()=>{
 await assert.rejects(()=>runOkxDemoExecutionMonitor({mode:"live"}),/DEMO_MODE_REQUIRED/);
 assert.rejects(()=>runOkxDemoExecutionMonitor({
  mode:"demo",batchSize:99,ledger:{listReconciliationCandidates(){}},reconciler:{reconcileIntent(){}}
 }),/INVALID_DEMO_EXECUTION_MONITOR/);
});
