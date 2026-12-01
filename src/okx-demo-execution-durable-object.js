import { OkxDemoExecutionLedger as CoreLedger } from "./okx-demo-execution-ledger.js";

function fail(code) { throw new Error(code); }
const validScope = value => typeof value === "string" && value.trim().length > 0 && value.length <= 128;

/** Stable, non-secret singleton key: one SQLite database per Demo account/risk scope. */
export function okxDemoExecutionObjectName(scopeId) {
  if (!validScope(scopeId)) fail("INVALID_EXECUTION_SCOPE");
  return "okx-demo-execution-v1:" + scopeId;
}

/** All callers for the same configured scope resolve to the same DO instance. */
export function getOkxDemoExecutionLedgerStub(env) {
  const scopeId = env?.OKX_DEMO_EXECUTION_SCOPE_ID;
  const namespace = env?.OKX_DEMO_EXECUTION_LEDGER;
  if (!validScope(scopeId) || !namespace ||
      typeof namespace.idFromName !== "function" || typeof namespace.get !== "function") {
    fail("EXECUTION_LEDGER_BINDING_REQUIRED");
  }
  return namespace.get(namespace.idFromName(okxDemoExecutionObjectName(scopeId)));
}

/**
 * Internal RPC adapter only. Do not add a public fetch route or expose these
 * methods through a general-purpose proxy. OIDC verification belongs in the
 * trusted Worker coordinator before approveIntent is called.
 */
export function createOkxDemoExecutionLedgerRpcClass(DurableObjectBase, LedgerClass = CoreLedger) {
  if (typeof DurableObjectBase !== "function" || typeof LedgerClass !== "function") {
    fail("INVALID_EXECUTION_DURABLE_OBJECT_CONFIGURATION");
  }
  return class OkxDemoExecutionLedgerRpc extends DurableObjectBase {
    constructor(ctx, env) {
      super(ctx, env);
      const scopeId = env?.OKX_DEMO_EXECUTION_SCOPE_ID;
      if (!validScope(scopeId)) fail("INVALID_EXECUTION_SCOPE");
      this.ledger = new LedgerClass(ctx, { scopeId, cryptoProvider: globalThis.crypto });
    }
    async createIntent(input) { return this.ledger.createIntent(input); }
    async approveIntent(input) { return this.ledger.approveIntent(input); }
    async rejectIntent(input) { return this.ledger.rejectIntent(input); }
    async claimSubmission(input) { return this.ledger.claimSubmission(input); }
    async recordSubmissionOutcome(input) { return this.ledger.recordSubmissionOutcome(input); }
    async recordReconciliation(input) { return this.ledger.recordReconciliation(input); }
    async freezeScope(input) { return this.ledger.freezeScope(input); }
    async recoverAbandonedSubmissions(input) { return this.ledger.recoverAbandonedSubmissions(input); }
    async listReconciliationCandidates(input) { return this.ledger.listReconciliationCandidates(input); }
    async getIntent(intentId) { return this.ledger.getIntent(intentId); }
    async getEvents(intentId) { return this.ledger.getEvents(intentId); }
    async getReconciliations(intentId) { return this.ledger.getReconciliations(intentId); }
    async getFreeze() { return this.ledger.getFreeze(); }
  };
}
