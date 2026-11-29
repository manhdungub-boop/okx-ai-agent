import { DurableObject } from "cloudflare:workers";
import worker from "./okx-demo-worker.js";
import { createOkxDemoSnapshotLedgerRpcClass } from "./okx-demo-worker-durable-object.js";

// Bind this class to a NEW, dedicated Preview-only SQLite Durable Object namespace.
export const OkxDemoSnapshotLedger =
  createOkxDemoSnapshotLedgerRpcClass(DurableObject);

export default worker;
