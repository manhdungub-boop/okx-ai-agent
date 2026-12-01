import { DurableObject } from "cloudflare:workers";
import worker from "./okx-demo-worker.js";
import { createOkxDemoSnapshotLedgerRpcClass } from "./okx-demo-worker-durable-object.js";
import { createOkxDemoExecutionLedgerRpcClass } from "./okx-demo-execution-durable-object.js";

// Each class has its own dedicated SQLite Durable Object namespace in Preview.
export const OkxDemoSnapshotLedger =
  createOkxDemoSnapshotLedgerRpcClass(DurableObject);
export const OkxDemoExecutionLedger =
  createOkxDemoExecutionLedgerRpcClass(DurableObject);

export default worker;
