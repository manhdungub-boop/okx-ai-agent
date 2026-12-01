import { OkxDemoExecutionLedger as CoreLedger } from "./okx-demo-execution-ledger.js";
import { runOkxDemoExecutionMonitorCron } from "./okx-demo-execution-monitor-cron.js";
import { getOkxDemoExecutionLedgerStub, okxDemoExecutionObjectName } from "./okx-demo-execution-ledger-binding.js";
export { getOkxDemoExecutionLedgerStub, okxDemoExecutionObjectName } from "./okx-demo-execution-ledger-binding.js";

function fail(code) { throw new Error(code); }
const validScope = value => typeof value === "string" && value.trim().length > 0 && value.length <= 128;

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
    #approvalAuthority;

    constructor(ctx, env) {
      super(ctx, env);
      const scopeId = env?.OKX_DEMO_EXECUTION_SCOPE_ID;
      if (!validScope(scopeId)) fail("INVALID_EXECUTION_SCOPE");
      this.ctx = ctx;
      this.env = env;
      this.#approvalAuthority = Object.freeze({ capability: "trusted-reviewer-boundary" });
      this.ledger = new LedgerClass(ctx, { scopeId, cryptoProvider: globalThis.crypto, approvalAuthority: this.#approvalAuthority });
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
            await this.ledger.deferReconciliation({ intentId:candidate.intentId, reason:"MONITOR_FAILED", now, retryAfterMs:30000 });
          }
        } catch {
          // Fail closed: storage/credential failures are surfaced by the owning Worker.
        }
      }
      await this.#scheduleAlarm();
    }
    async createIntent(input) { return this.ledger.createIntent(input); }
    // The Worker coordinator must validate Cloudflare Access/OIDC and derive reviewer before invoking these internal RPC methods.
    async approveIntent(input) { return this.ledger.approveIntent({ ...input, authority:this.#approvalAuthority }); }
    async rejectIntent(input) { return this.ledger.rejectIntent({ ...input, authority:this.#approvalAuthority }); }
    async claimSubmission(input) { const result=await this.ledger.claimSubmission(input); await this.#scheduleAlarm(); return result; }
    async recordSubmissionOutcome(input) { const result=await this.ledger.recordSubmissionOutcome(input); await this.#scheduleAlarm(); return result; }
    async recordReconciliation(input) { const result=await this.ledger.recordReconciliation(input); await this.#scheduleAlarm(); return result; }
    async freezeScope(input) { const result=await this.ledger.freezeScope(input); await this.#scheduleAlarm(); return result; }
    async deferReconciliation(input) { const result=await this.ledger.deferReconciliation(input); await this.#scheduleAlarm(); return result; }
    async deferReconciliation(input) { const result=await this.ledger.deferReconciliation(input); await this.#scheduleAlarm(); return result; }
    async recoverAbandonedSubmissions(input) { const result=await this.ledger.recoverAbandonedSubmissions(input); await this.#scheduleAlarm(); return result; }
    async listReconciliationCandidates(input) { const result=await this.ledger.listReconciliationCandidates(input); await this.#scheduleAlarm(); return result; }
    async getIntent(intentId) { return this.ledger.getIntent(intentId); }
    async getEvents(intentId) { return this.ledger.getEvents(intentId); }
    async getReconciliations(intentId) { return this.ledger.getReconciliations(intentId); }
    async getFreeze() { return this.ledger.getFreeze(); }
  };
}
