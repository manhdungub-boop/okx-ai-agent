import test from "node:test";
import assert from "node:assert/strict";
import { createCloudflareAccessReviewerAuthenticator } from "../src/cloudflare-access-reviewer-authenticator.js";

const ownerEmail="manhdungub@gmail.com";
const expectedEmail=ownerEmail;

test("Cloudflare Access reviewer creates one DO-backed session per owner assertion",async()=>{
 const sessions=new Map();let created=0,touched=0;
 const ledger={
  async createReviewerSession(input){created++;sessions.set(input.sessionHash,{subject:input.subject,absoluteExpiresAt:input.absoluteExpiresAt,idleExpiresAt:input.idleExpiresAt});return {created:true};},
  async resolveReviewerSession({sessionHash,now}){const s=sessions.get(sessionHash);return s&&now<s.absoluteExpiresAt&&now<s.idleExpiresAt?s:null;},
  async touchReviewerSession({sessionHash}){touched++;return sessions.get(sessionHash)||null;}
 };
 const auth=createCloudflareAccessReviewerAuthenticator({
  executionLedger:ledger,identity:{email:"  MANHDUNGUB@GMAIL.COM "},expectedEmail,
  cryptoProvider:globalThis.crypto,clock:()=>1_800_000_000_000
 });
 const request=new Request("https://preview.example.test/api/demo/execution/health",{
  headers:{"Cf-Access-Jwt-Assertion":"a".repeat(256)}
 });
 const first=await auth(request),second=await auth(request);
 assert.equal(first.subject,"cloudflare-access-owner");
 assert.equal(first.authMethod,"cloudflare_access");
 assert.match(first.sessionSecret,/^[A-Za-z0-9_-]{43}$/);
 assert.match(first.csrfToken,/^[a-f0-9]{64}$/);
 assert.equal(first.sessionSecret,second.sessionSecret);
 assert.equal(created,1);
 assert.equal(touched,0);
});

test("Cloudflare Access reviewer fails closed without a verified Access assertion",async()=>{
 let created=0;
 const auth=createCloudflareAccessReviewerAuthenticator({
  executionLedger:{async createReviewerSession(){created++;},async resolveReviewerSession(){return null;},async touchReviewerSession(){return null;}},
  identity:{email:ownerEmail},expectedEmail,cryptoProvider:globalThis.crypto,clock:()=>1_800_000_000_000
 });
 assert.equal(await auth(new Request("https://preview.example.test/")),null);
 assert.equal(created,0);
});

test("Cloudflare Access reviewer rejects a non-owner identity before session creation",()=>{
 assert.throws(()=>createCloudflareAccessReviewerAuthenticator({
  executionLedger:{createReviewerSession(){},resolveReviewerSession(){},touchReviewerSession(){}},
  identity:{email:"attacker@example.test"},expectedEmail,cryptoProvider:globalThis.crypto
 }),/CLOUDFLARE_ACCESS_REVIEWER_CONFIGURATION_INVALID/);
});

test("Cloudflare Access reviewer requires an identity supplied by the Access runtime",()=>{
 assert.throws(()=>createCloudflareAccessReviewerAuthenticator({
  executionLedger:{createReviewerSession(){},resolveReviewerSession(){},touchReviewerSession(){}},
  identity:null,expectedEmail,cryptoProvider:globalThis.crypto
 }),/CLOUDFLARE_ACCESS_REVIEWER_CONFIGURATION_INVALID/);
});

test("Cloudflare Access reviewer requires an explicit owner email",()=>{
 assert.throws(()=>createCloudflareAccessReviewerAuthenticator({
  executionLedger:{createReviewerSession(){},resolveReviewerSession(){},touchReviewerSession(){}},
  identity:{email:ownerEmail},cryptoProvider:globalThis.crypto
 }),/CLOUDFLARE_ACCESS_REVIEWER_CONFIGURATION_INVALID/);
});
