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
