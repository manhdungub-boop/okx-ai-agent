import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoHumanApprovalGate } from "../src/okx-demo-human-approval-gate.js";

const fingerprint="a".repeat(64);
function approvalRequest(){
 return {marker:"trusted-request",headers:{get:name=>name==="Cf-Access-Jwt-Assertion"?"signed-access-token":null}};
}
function fixture(principal){
 const calls=[];
 const ledger={approveIntent(input){calls.push(input);return {approved:true,reviewer:input.reviewer};},rejectIntent(input){calls.push(input);return {rejected:true,reviewer:input.reviewer};}};
 const gate=createOkxDemoHumanApprovalGate({
  authenticateRequest:async request=>{assert.equal(request.marker,"trusted-request");return principal;},
  ledger,clock:()=>1800000000000
 });
 return {gate,calls};
}
test("only verified reviewer principal can consume durable approval",async()=>{
 const {gate,calls}=fixture({subject:"google-oauth-subject-123",roles:["reviewer"]});
 const result=await gate.approve({request:approvalRequest(),intentId:"intent-1",fingerprint,confirmationPhrase:"APPROVE intent-1"});
 assert.equal(result.approved,true);
 assert.deepEqual(calls,[{
  intentId:"intent-1",fingerprint,confirmationPhrase:"APPROVE intent-1",
  reviewer:"google-oauth-subject-123",accessToken:"signed-access-token",now:1800000000000
 }]);
});
test("rejects missing principal or missing reviewer role before ledger mutation",async()=>{
 for(const principal of [null,{subject:"user-1",roles:["viewer"]},{subject:"",roles:["reviewer"]}]){
  const {gate,calls}=fixture(principal);
  await assert.rejects(()=>gate.approve({request:approvalRequest(),intentId:"intent-1",fingerprint,confirmationPhrase:"APPROVE intent-1"}),/REVIEWER_AUTHENTICATION_REQUIRED/);
  assert.equal(calls.length,0);
 }
});

test("requires the signed Cloudflare Access JWT for the Durable Object to re-verify",async()=>{
 const {gate,calls}=fixture({subject:"google-oauth-subject-789",roles:["reviewer"]});
 const requestWithoutToken={marker:"trusted-request",headers:{get:()=>null}};
 await assert.rejects(()=>gate.approve({
  request:requestWithoutToken,intentId:"intent-no-access-token",fingerprint,
  confirmationPhrase:"APPROVE intent-no-access-token"
 }),/REVIEWER_ACCESS_TOKEN_REQUIRED/);
 assert.equal(calls.length,0);
});

test("only verified reviewer principal can reject and release a pending intent",async()=>{
 const {gate,calls}=fixture({subject:"google-oauth-subject-456",roles:["reviewer"]});
 const result=await gate.reject({request:approvalRequest(),intentId:"intent-2",fingerprint,confirmationPhrase:"REJECT intent-2"});
 assert.equal(result.rejected,true);
 assert.deepEqual(calls,[{
  intentId:"intent-2",fingerprint,confirmationPhrase:"REJECT intent-2",
  reviewer:"google-oauth-subject-456",accessToken:"signed-access-token",now:1800000000000
 }]);
});

test("rejects malformed approval request before authentication",async()=>{
 let called=false;
 const gate=createOkxDemoHumanApprovalGate({authenticateRequest:async()=>{called=true;return null;},ledger:{approveIntent(){},rejectIntent(){}},clock:()=>1});
 await assert.rejects(()=>gate.approve({request:{},intentId:"intent-1",fingerprint:"bad",confirmationPhrase:"APPROVE intent-1"}),/INVALID_HUMAN_APPROVAL_REQUEST/);
 assert.equal(called,false);
});
