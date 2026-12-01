import { OkxDemoExecutionLedger as CoreLedger } from "./okx-demo-execution-ledger.js";
import { runOkxDemoExecutionMonitorCron } from "./okx-demo-execution-monitor-cron.js";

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
      this.ctx = ctx;
      this.env = env;
      this.ledger = new LedgerClass(ctx, { scopeId, cryptoProvider: globalThis.crypto });
    }
    async #scheduleAlarm() {
      if (typeof this.ledger.getNextReconciliationAt !== "function" ||
          typeof this.ctx?.storage?.setAlarm !== "function") return;
      const next = this.ledger.getNextReconciliationAt();
      if (Number.isSafeInteger(next)) {
        await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
      } else if (typeof this.ctx.storage.deleteAlarm === "function") {
        await this.ctx.storage.deleteAlarm();
      }
    }
    async alarm() {
      try {
        await runOkxDemoExecutionMonitorCron(this.env, () => Date.now(), this.ledger);
      } catch {
        try {
          const now = Date.now();
          const due = this.ledger.listReconciliationCandidates({ now, limit: 10 });
          for (const candidate of due) {
            await this.ledger.freezeScope({ intentId:candidate.intentId, reason:"MONITOR_FAILED", now });
          }
        } catch {
          // Fail closed: storage/credential failures are surfaced by the owning Worker.
        }
      }
      await this.#scheduleAlarm();
    }
    async createIntent(input) { return this.ledger.createIntent(input); }
    async approveIntent(input) { return this.ledger.approveIntent(input); }
    async rejectIntent(input) { return this.ledger.rejectIntent(input); }
    async claimSubmission(input) { const result=await this.ledger.claimSubmission(input); await this.#scheduleAlarm(); return result; }
    async recordSubmissionOutcome(input) { const result=await this.ledger.recordSubmissionOutcome(input); await this.#scheduleAlarm(); return result; }
    async recordReconciliation(input) { const result=await this.ledger.recordReconciliation(input); await this.#scheduleAlarm(); return result; }
    async freezeScope(input) { const result=await this.ledger.freezeScope(input); await this.#scheduleAlarm(); return result; }
    async deferReconciliation(input) { const result=await this.ledger.deferReconciliation(input); await this.#scheduleAlarm(); return result; }
    async recoverAbandonedSubmissions(input) { const result=await this.ledger.recoverAbandonedSubmissions(input); await this.#scheduleAlarm(); return result; }
    async listReconciliationCandidates(input) { const result=await this.ledger.listReconciliationCandidates(input); await this.#scheduleAlarm(); return result; }
    async getIntent(intentId) { return this.ledger.getIntent(intentId); }
    async getEvents(intentId) { return this.ledger.getEvents(intentId); }
    async getReconciliations(intentId) { return this.ledger.getReconciliations(intentId); }
    async getFreeze() { return this.ledger.getFreeze(); }
  };
}
