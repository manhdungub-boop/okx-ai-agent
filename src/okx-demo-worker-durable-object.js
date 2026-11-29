import { OkxDemoSnapshotLedger as CoreLedger } from "./okx-demo-durable-object-ledger.js";

function fail(code) { throw new Error(code); }

/**
 * Creates the Cloudflare RPC surface around the storage-only ledger.
 * The injected base keeps this adapter testable in Node without emulating
 * Cloudflare's module loader. Only the methods required by the scheduler
 * are exposed remotely, and every RPC method is asynchronous.
 */
export function createOkxDemoSnapshotLedgerRpcClass(DurableObjectBase, LedgerClass = CoreLedger) {
  if (typeof DurableObjectBase !== "function" || typeof LedgerClass !== "function") {
    fail("INVALID_DURABLE_OBJECT_RPC_CONFIGURATION");
  }

  return class OkxDemoSnapshotLedgerRpc extends DurableObjectBase {
    constructor(ctx, env) {
      super(ctx, env);
      this.ledger = new LedgerClass(ctx, env);
    }

    async getLatestSnapshotTimes() {
      return this.ledger.getLatestSnapshotTimes();
    }

    async claimSnapshotRun(input) {
      return this.ledger.claimSnapshotRun(input);
    }

    async releaseSnapshotRun(input) {
      return this.ledger.releaseSnapshotRun(input);
    }

    async appendEquitySnapshot(input) {
      return this.ledger.appendEquitySnapshot(input);
    }

    async appendCashBalanceSnapshot(input) {
      return this.ledger.appendCashBalanceSnapshot(input);
    }
  };
}
