import test from "node:test";
import assert from "node:assert/strict";
import { createCloudflareAccessAuthenticator } from "../src/cloudflare-access-authenticator.js";
import { createOkxDemoHumanApprovalGate } from "../src/okx-demo-human-approval-gate.js";

const now=1800000000000;
const issuer="https://demo-team.cloudflareaccess.com";
const audience="access-app-audience";
const email="manhdungub@gmail.com";
const b64url=bytes=>{
 const data=typeof bytes==="string"?new TextEncoder().encode(bytes):bytes;
 let binary="";
 for(const byte of data) binary+=String.fromCharCode(byte);
 return btoa(binary).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
};
async function keys(){
 const pair=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
 const jwk=await crypto.subtle.exportKey("jwk",pair.publicKey);
 jwk.kid="access-key-1";jwk.use="sig";jwk.alg="RS256";jwk.key_ops=["verify"];
 return {pair,jwk};
}
async function token(pair,claims={},header={}){
 const h=b64url(JSON.stringify({alg:"RS256",kid:"access-key-1",typ:"JWT",...header}));
 const p=b64url(JSON.stringify({
  iss:issuer,aud:audience,sub:"google-oauth-subject",email,
  iat:Math.floor(now/1000)-1,exp:Math.floor(now/1000)+300,...claims
 }));
 const signed=new TextEncoder().encode(h+"."+p);
 const sig=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",pair.privateKey,signed);
 return h+"."+p+"."+b64url(new Uint8Array(sig));
}
function response(jwks,status=200){
 return new Response(JSON.stringify(jwks),{status,headers:{"content-type":"application/json"}});
}
function request(jwt){
 return new Request("https://preview.example.test/api/approve",{headers:{"Cf-Access-Jwt-Assertion":jwt}});
}
async function fixture(){
 const {pair,jwk}=await keys();
 const calls=[];
 const auth=createCloudflareAccessAuthenticator({
  teamDomain:"demo-team.cloudflareaccess.com",audience,allowedEmails:[email],
  fetchImpl:async(url,options)=>{calls.push({url,options});return response({keys:[jwk]});},
  clock:()=>now
 });
 return {pair,jwk,auth,calls};
}

test("accepts a valid Cloudflare Access JWT for the allowlisted reviewer and caches JWKS",async()=>{
 const {pair,auth,calls}=await fixture();
 const jwt=await token(pair);
 const principal=await auth(request(jwt));
 assert.deepEqual(principal,{subject:"google-oauth-subject",email,reviewer:email,roles:["reviewer"],issuer,audience});
 assert.equal((await auth(request(jwt))).email,email);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,issuer+"/cdn-cgi/access/certs");
 assert.equal(calls[0].options.redirect,"error");
});

test("allowlisted Cloudflare Access identity passes the durable human approval gate",async()=>{
 const {pair,auth}=await fixture();
 const calls=[];
 const gate=createOkxDemoHumanApprovalGate({
  authenticateRequest:auth,
  ledger:{
   approveIntent(input){calls.push(input);return {approved:true};},
   rejectIntent(){return {rejected:true};}
  },
  clock:()=>now
 });
 const result=await gate.approve({
  request:request(await token(pair)),intentId:"intent-access-review",
  fingerprint:"a".repeat(64),confirmationPhrase:"APPROVE intent-access-review"
 });
 assert.equal(result.approved,true);
 assert.equal(calls.length,1);
 assert.equal(calls[0].reviewer,"google-oauth-subject");
});

test("rejects non-allowlisted email, wrong audience, wrong issuer, and expired tokens",async()=>{
 const {pair,auth}=await fixture();
 assert.equal(await auth(request(await token(pair,{email:"attacker@example.test"}))),null);
 assert.equal(await auth(request(await token(pair,{aud:"wrong-audience"}))),null);
 assert.equal(await auth(request(await token(pair,{iss:"https://attacker.example"}))),null);
 assert.equal(await auth(request(await token(pair,{exp:Math.floor(now/1000)-100}))),null);
});

test("rejects altered signatures and token-controlled key URLs",async()=>{
 const {pair,auth}=await fixture();
 const good=await token(pair);
 const parts=good.split(".");
 const badSignature=parts[0]+"."+parts[1]+"."+b64url("not-a-signature");
 assert.equal(await auth(request(badSignature)),null);
 assert.equal(await auth(request(await token(pair,{}, {jku:"https://attacker.example/jwks"}))),null);
 assert.equal(await auth(request(await token(pair,{}, {alg:"none"}))),null);
});


test("rejects a JWKS entry containing private RSA key material",async()=>{
 const {pair,jwk}=await keys();
 const jwt=await token(pair);
 const auth=createCloudflareAccessAuthenticator({
  teamDomain:"demo-team.cloudflareaccess.com",audience,allowedEmails:[email],
  fetchImpl:async()=>response({keys:[{...jwk,d:"private-component"}]}),clock:()=>now
 });
 assert.equal(await auth(request(jwt)),null);
});

test("fails closed when the pinned JWKS endpoint is unavailable or malformed",async()=>{
 const {pair}=await fixture();
 const jwt=await token(pair);
 const unavailable=createCloudflareAccessAuthenticator({
  teamDomain:"demo-team.cloudflareaccess.com",audience,allowedEmails:[email],
  fetchImpl:async()=>response({keys:[]},503),clock:()=>now
 });
 await assert.rejects(()=>unavailable(request(jwt)),/ACCESS_JWKS_UNAVAILABLE/);
 const malformed=createCloudflareAccessAuthenticator({
  teamDomain:"demo-team.cloudflareaccess.com",audience,allowedEmails:[email],
  fetchImpl:async()=>new Response("not-json",{status:200,headers:{"content-type":"text/plain"}}),clock:()=>now
 });
 await assert.rejects(()=>malformed(request(jwt)),/ACCESS_JWKS_CONTENT_TYPE_INVALID/);
});

test("rejects untrusted configuration and missing Access assertion",async()=>{
 assert.throws(()=>createCloudflareAccessAuthenticator({teamDomain:"attacker.example",audience,allowedEmails:[email]}),/INVALID_CLOUDFLARE_ACCESS_CONFIGURATION/);
 const {auth}=await fixture();
 assert.equal(await auth(new Request("https://preview.example.test/")),null);
});
