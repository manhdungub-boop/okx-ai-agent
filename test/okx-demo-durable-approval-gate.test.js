import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoDurableApprovalGate } from "../src/okx-demo-durable-approval-gate.js";

const accessToken="test-access-jwt";
const request=()=>new Request("https://preview.example.test/api/approve",{headers:{"Cf-Access-Jwt-Assertion":accessToken}});
const intentId="intent-1",fingerprint="a".repeat(64);
function fixture({principal={subject:"google-sub",reviewer:"manhdungub@gmail.com"},authenticateRequest}={}){
 const calls=[];
 const ledger={
  async approveIntent(input){calls.push(["approve",input]);return {approved:true,reviewer:input.reviewer};},
  async rejectIntent(input){calls.push(["reject",input]);return {rejected:true,reviewer:input.reviewer};}
 };
 const gate=createOkxDemoDurableApprovalGate({ledger,authenticateRequest:authenticateRequest || (async()=>principal)});
 return {gate,calls};
}

test("derives reviewer only from verified Access principal and ignores caller reviewer",async()=>{
 const {gate,calls}=fixture();
 const result=await gate.approve({request:request(),intentId,fingerprint,
  confirmationPhrase:"APPROVE intent-1",reviewer:"attacker@example.test"});
 assert.deepEqual(result,{approved:true,reviewer:"manhdungub@gmail.com"});
 assert.deepEqual(calls,[["approve",{intentId,fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"manhdungub@gmail.com",accessToken}]]);
});

test("requires a verified principal for both approval and rejection",async()=>{
 const {gate,calls}=fixture({principal:null});
 assert.deepEqual(await gate.approve({request:request(),intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"}),
  {approved:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.deepEqual(await gate.reject({request:request(),intentId,fingerprint,confirmationPhrase:"REJECT intent-1"}),
  {rejected:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.equal(calls.length,0);
});

test("authentication exceptions and missing request fail closed",async()=>{
 const {gate,calls}=fixture({authenticateRequest:async()=>{throw new Error("JWKS unavailable");}});
 assert.deepEqual(await gate.approve({request:request(),intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"}),
  {approved:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.deepEqual(await gate.reject({intentId,fingerprint,confirmationPhrase:"REJECT intent-1"}),
  {rejected:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.equal(calls.length,0);
});

test("durable ledger failures do not report successful approval or rejection",async()=>{
 const gate=createOkxDemoDurableApprovalGate({
  ledger:{async approveIntent(){throw new Error("db");},async rejectIntent(){throw new Error("db");}},
  authenticateRequest:async()=>({subject:"sub",reviewer:"manhdungub@gmail.com"})
 });
 assert.deepEqual(await gate.approve({request:request(),intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"}),
  {approved:false,reason:"DURABLE_APPROVAL_FAILED"});
 assert.deepEqual(await gate.reject({request:request(),intentId,fingerprint,confirmationPhrase:"REJECT intent-1"}),
  {rejected:false,reason:"DURABLE_REJECTION_FAILED"});
});

test("rejects invalid gate configuration",()=>{
 assert.throws(()=>createOkxDemoDurableApprovalGate({}),/INVALID_DURABLE_APPROVAL_GATE/);
});
