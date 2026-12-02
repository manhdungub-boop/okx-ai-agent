import { OkxDemoExecutionLedger as CoreLedger } from "./okx-demo-execution-ledger.js";
import { createGoogleReviewerAuthenticator } from "./google-reviewer-authenticator.js";
import { runOkxDemoExecutionMonitorCron } from "./okx-demo-execution-monitor-cron.js";
import { getOkxDemoExecutionLedgerStub, okxDemoExecutionObjectName } from "./okx-demo-execution-ledger-binding.js";
export { getOkxDemoExecutionLedgerStub, okxDemoExecutionObjectName } from "./okx-demo-execution-ledger-binding.js";

function fail(code) { throw new Error(code); }
const validScope = value => typeof value === "string" && value.trim().length > 0 && value.length <= 128;

/**
 * Internal RPC adapter only. Do not add a public fetch route or expose these
 * methods through a general-purpose proxy. The Worker coordinator must still
 * authenticate every request; this object independently verifies the Google OIDC ID token.
 */
export function createOkxDemoExecutionLedgerRpcClass(DurableObjectBase, LedgerClass = CoreLedger, GoogleAuthenticatorFactory = createGoogleReviewerAuthenticator) {
  if (typeof DurableObjectBase !== "function" || typeof LedgerClass !== "function" || typeof GoogleAuthenticatorFactory !== "function") {
    fail("INVALID_EXECUTION_DURABLE_OBJECT_CONFIGURATION");
  }
  return class OkxDemoExecutionLedgerRpc extends DurableObjectBase {
    #approvalAuthority;
    #authenticateGoogle;
    #monitorFailureLatched = null;
    #monitorFailureKey = "okx-demo-execution-monitor-failure-v1";

    constructor(ctx, env) {
      super(ctx, env);
      const scopeId = env?.OKX_DEMO_EXECUTION_SCOPE_ID;
      if (!validScope(scopeId)) fail("INVALID_EXECUTION_SCOPE");
      this.ctx = ctx;
      this.env = env;
      this.#approvalAuthority = Object.freeze({ capability: "trusted-reviewer-boundary" });
      const allowedSubjects = typeof env?.GOOGLE_REVIEWER_SUBJECTS === "string"
        ? env.GOOGLE_REVIEWER_SUBJECTS.split(",").map(value=>value.trim())
        : [];
      this.#authenticateGoogle = typeof env?.GOOGLE_OAUTH_CLIENT_ID === "string" && allowedSubjects.length
        ? GoogleAuthenticatorFactory({
            clientId:env.GOOGLE_OAUTH_CLIENT_ID,
            allowedSubjects,fetchImpl:globalThis.fetch,cryptoProvider:globalThis.crypto
          })
        : null;
      this.ledger = new LedgerClass(ctx, { scopeId, cryptoProvider: globalThis.crypto, approvalAuthority: this.#approvalAuthority });
    }
    async #scheduleAlarm() {
      if (typeof this.ledger.getNextReconciliationAt !== "function" ||
          typeof this.ctx?.storage?.setAlarm !== "function") return;
      const now=Date.now();
      const next=this.ledger.getNextReconciliationAt();
      let persistedFailure=null;
      if(!this.#monitorFailureLatched&&typeof this.ctx?.storage?.get==="function") {
        try { persistedFailure=await this.ctx.storage.get(this.#monitorFailureKey); }
        catch {
          // Storage health is unknown: retain a recovery wake-up rather than
          // deleting the only alarm after a Durable Object restart.
          await this.ctx.storage.setAlarm(now+30000);
          return;
        }
      }
      if(this.#monitorFailureLatched||persistedFailure) {
        const retryAt=now+30000;
        const target=Number.isSafeInteger(next)?Math.min(next,retryAt):retryAt;
        await this.ctx.storage.setAlarm(Math.max(target,now+1000));
      } else if(Number.isSafeInteger(next)) {
        await this.ctx.storage.setAlarm(Math.max(next,now+1000));
      } else if(typeof this.ctx.storage.deleteAlarm==="function") {
        await this.ctx.storage.deleteAlarm();
      }
    }
    async #assertMonitorHealthy() {
      if(this.#monitorFailureLatched) fail("EXECUTION_MONITOR_FAIL_CLOSED");
      if(typeof this.ctx?.storage?.get!=="function") return; // lightweight unit-test adapter only
      let failure;
      try { failure=await this.ctx.storage.get(this.#monitorFailureKey); }
      catch(error) {
        this.#monitorFailureLatched={reason:"MONITOR_HEALTH_STORAGE_UNAVAILABLE",failedAt:Date.now()};
        // A transient storage read failure must not permanently strand a fresh
        // object without an alarm that can re-check health after storage recovers.
        try {
          if(typeof this.ctx?.storage?.setAlarm==="function") {
            await this.ctx.storage.setAlarm(Date.now()+30000);
          }
        } catch {}
        throw new Error("EXECUTION_MONITOR_HEALTH_UNVERIFIED",{cause:error});
      }
      if(failure) {
        this.#monitorFailureLatched=failure;
        fail("EXECUTION_MONITOR_FAIL_CLOSED");
      }
      // The SQL ledger is the second durable containment boundary if the
      // independent DO-storage latch could not be persisted.
      const scopeFreeze=typeof this.ledger?.getFreeze==="function"
        ? await this.ledger.getFreeze() : null;
      if(scopeFreeze?.frozen===true&&scopeFreeze.reason==="MONITOR_FAILED") {
        this.#monitorFailureLatched={reason:"MONITOR_FAILED_SQL_FALLBACK"};
        fail("EXECUTION_MONITOR_FAIL_CLOSED");
      }
    }
    async alarm() {
      try {
        await runOkxDemoExecutionMonitorCron(this.env, () => Date.now(), this.ledger);
        // A complete monitor pass may clear a monitor-wide SQL freeze only
        // after every intent-owned freeze obligation has been resolved.
        if(typeof this.ledger?.clearMonitorFailureFreeze==="function") {
          this.ledger.clearMonitorFailureFreeze({now:Date.now()});
        }
        // Clear the independent fail-closed latch only after a complete monitor pass.
        if(this.#monitorFailureLatched || typeof this.ctx?.storage?.get==="function") {
          if(typeof this.ctx?.storage?.delete!=="function") fail("MONITOR_FAILURE_LATCH_CLEAR_UNAVAILABLE");
          await this.ctx.storage.delete(this.#monitorFailureKey);
        }
        this.#monitorFailureLatched=null;
      } catch (monitorError) {
        const now=Date.now();
        const failure=Object.freeze({reason:"MONITOR_FAILED",failedAt:now,errorCode:String(monitorError?.message||"MONITOR_FAILED").slice(0,160)});
        this.#monitorFailureLatched=failure;
        // Schedule first, then attempt both independent durable barriers.
        // A failed latch write must not prevent the SQL-wide freeze fallback.
        const fallbackErrors=[];
        try {
          if(typeof this.ctx?.storage?.setAlarm!=="function") fail("MONITOR_RETRY_ALARM_UNAVAILABLE");
          await this.ctx.storage.setAlarm(now+30000);
        } catch(error) { fallbackErrors.push(error); }
        try {
          if(typeof this.ctx?.storage?.put!=="function") fail("MONITOR_FAILURE_LATCH_STORAGE_UNAVAILABLE");
          await this.ctx.storage.put(this.#monitorFailureKey,failure);
        } catch(error) { fallbackErrors.push(error); }
        try {
          if(typeof this.ledger?.freezeScopeForMonitorFailure==="function") {
            await this.ledger.freezeScopeForMonitorFailure({now});
          }
          const due=await this.ledger.listReconciliationCandidates({now,limit:10});
          for(const candidate of due) {
            await this.ledger.freezeScope({intentId:candidate.intentId,reason:"MONITOR_FAILED",now});
            await this.ledger.deferReconciliation({intentId:candidate.intentId,reason:"MONITOR_FAILED",now,retryAfterMs:30000});
          }
        } catch(error) { fallbackErrors.push(error); }
        // If every durable barrier was written, retain the retry and let this
        // alarm finish normally; otherwise surface the persistence failure.
        if(fallbackErrors.length) {
          throw new Error("EXECUTION_MONITOR_FAIL_CLOSED",{
            cause:new AggregateError(fallbackErrors,"MONITOR_FAILURE_PERSISTENCE_INCOMPLETE")
          });
        }
      }
      await this.#scheduleAlarm();
    }
    async recordScheduledMonitorFailure() {
      const now=Date.now();
      const failure=Object.freeze({reason:"SCHEDULED_MONITOR_FAILED",failedAt:now,errorCode:"SCHEDULED_MONITOR_FAILED"});
      this.#monitorFailureLatched=failure;
      const failures=[];
      try {
        if(typeof this.ctx?.storage?.setAlarm!=="function") fail("MONITOR_RETRY_ALARM_UNAVAILABLE");
        await this.ctx.storage.setAlarm(now+30000);
      } catch(error) { failures.push(error); }
      try {
        if(typeof this.ctx?.storage?.put!=="function") fail("MONITOR_FAILURE_LATCH_STORAGE_UNAVAILABLE");
        await this.ctx.storage.put(this.#monitorFailureKey,failure);
      } catch(error) { failures.push(error); }
      try {
        if(typeof this.ledger?.freezeScopeForMonitorFailure==="function") {
          await this.ledger.freezeScopeForMonitorFailure({now});
        }
        const due=await this.ledger.listReconciliationCandidates({now,limit:10});
        for(const candidate of due) {
          await this.ledger.freezeScope({intentId:candidate.intentId,reason:"MONITOR_FAILED",now});
          await this.ledger.deferReconciliation({intentId:candidate.intentId,reason:"MONITOR_FAILED",now,retryAfterMs:30000});
        }
      } catch(error) { failures.push(error); }
      if(failures.length) {
        throw new Error("MONITOR_FAILURE_RECOVERY_INCOMPLETE",{cause:new AggregateError(failures)});
      }
      return Object.freeze({frozen:true,retryAt:now+30000});
    }
    async createIntent(input) { await this.#assertMonitorHealthy(); return this.ledger.createIntent(input); }
    async #verifiedReviewer(idToken) {
      if (!this.#authenticateGoogle || typeof idToken !== "string" || !idToken.trim()) {
        fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
      }
      const request = new Request("https://internal.invalid/okx-demo-approval", {
        headers: { Authorization: "Bearer " + idToken }
      });
      const principal = await this.#authenticateGoogle(request);
      if (!principal || typeof principal.subject !== "string" || !principal.subject.trim() ||
          !Array.isArray(principal.roles) || !principal.roles.includes("reviewer")) {
        fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
      }
      return principal.subject;
    }
    // The Durable Object independently verifies the pinned Google OIDC ID token.
    // Caller-supplied reviewer fields are ignored; the private capability is injected only after verification.
    async approveIntent(input) {
      const reviewer = await this.#verifiedReviewer(input?.idToken);
      const { idToken, ...safeInput } = input;
      return this.ledger.approveIntent({ ...safeInput, reviewer, authority:this.#approvalAuthority });
    }
    async rejectIntent(input) {
      const reviewer = await this.#verifiedReviewer(input?.idToken);
      const { idToken, ...safeInput } = input;
      return this.ledger.rejectIntent({ ...safeInput, reviewer, authority:this.#approvalAuthority });
    }
    async claimSubmission(input) { await this.#assertMonitorHealthy(); const result=await this.ledger.claimSubmission(input); await this.#scheduleAlarm(); return result; }
    async markPostStarted(input) { await this.#assertMonitorHealthy(); const result=await this.ledger.markPostStarted(input); await this.#scheduleAlarm(); return result; }
    async recordPreflightFailure(input) { const result=await this.ledger.recordPreflightFailure(input); await this.#scheduleAlarm(); return result; }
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
