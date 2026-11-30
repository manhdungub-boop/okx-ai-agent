import { DurableObject } from "cloudflare:workers";
import worker from "./okx-demo-worker.js";
import { createOkxDemoSnapshotLedgerRpcClass } from "./okx-demo-worker-durable-object.js";
import { createOkxDemoAccountBillsArchiveStoreRpcClass } from "./okx-demo-account-bills-archive-durable-object.js";
export { createOkxDemoAccountBillsArchiveRuntime } from "./okx-demo-account-bills-archive-worker-runtime.js";

// Bind each class to a NEW, dedicated Preview-only SQLite Durable Object namespace.
export const OkxDemoSnapshotLedger =
  createOkxDemoSnapshotLedgerRpcClass(DurableObject);

// Keep quarterly archive state and staged archive rows outside the snapshot/risk ledger.
export const OkxDemoAccountBillsArchiveStore =
  createOkxDemoAccountBillsArchiveStoreRpcClass(DurableObject);

export default worker;
