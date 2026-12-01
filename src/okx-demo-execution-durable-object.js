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
    async #storageTransaction(callback) {
      const storage = this.ctx?.storage;
      if (!storage || typeof storage.transaction !== "function") {
        fail("OAUTH_SESSION_STORAGE_REQUIRED");
      }
      return storage.transaction(callback);
    }
    async createOAuthTransaction(input) {
      const value = input && typeof input === "object" ? input : {};
      const { stateHash, cookieHash, nonce, codeVerifier, redirectUri, expiresAt, now } = value;
      if (typeof stateHash !== "string" || !/^[a-f0-9]{64}$/.test(stateHash) ||
          typeof cookieHash !== "string" || !/^[a-f0-9]{64}$/.test(cookieHash) ||
          typeof nonce !== "string" || !/^[A-Za-z0-9._~-]{16,256}$/.test(nonce) ||
          typeof codeVerifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier) ||
          typeof redirectUri !== "string" || redirectUri.length > 2048 ||
          !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) ||
          expiresAt <= now || expiresAt - now > 10 * 60 * 1000) {
        fail("INVALID_OAUTH_TRANSACTION");
      }
      const key = "okx-demo-oauth-transaction:v1:" + stateHash;
      return this.#storageTransaction(async storage => {
        const existing = await storage.get(key);
        if (existing && Number.isSafeInteger(existing.expiresAt) && existing.expiresAt > now) {
          fail("OAUTH_TRANSACTION_ALREADY_EXISTS");
        }
        await storage.put(key, { stateHash, cookieHash, nonce, codeVerifier, redirectUri, expiresAt });
        return { created: true };
      });
    }
    async consumeOAuthTransaction(input) {
      const value = input && typeof input === "object" ? input : {};
      const { stateHash, cookieHash, now } = value;
      if (typeof stateHash !== "string" || !/^[a-f0-9]{64}$/.test(stateHash) ||
          typeof cookieHash !== "string" || !/^[a-f0-9]{64}$/.test(cookieHash) ||
          !Number.isSafeInteger(now)) fail("INVALID_OAUTH_TRANSACTION_LOOKUP");
      const key = "okx-demo-oauth-transaction:v1:" + stateHash;
      return this.#storageTransaction(async storage => {
        const record = await storage.get(key);
        if (!record) return null;
        if (record.cookieHash !== cookieHash) return null;
        if (!Number.isSafeInteger(record.expiresAt) || now >= record.expiresAt) {
          await storage.delete(key);
          return null;
        }
        await storage.delete(key);
        const { cookieHash: ignoredCookieHash, stateHash: ignoredStateHash, ...safeRecord } = record;
        return safeRecord;
      });
    }
    async createReviewerSession(input) {
      const value = input && typeof input === "object" ? input : {};
      const { sessionHash, subject, createdAt, absoluteExpiresAt, idleExpiresAt, now } = value;
      if (typeof sessionHash !== "string" || !/^[a-f0-9]{64}$/.test(sessionHash) ||
          typeof subject !== "string" || !subject.trim() || subject.length > 256 ||
          !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(now) || createdAt !== now ||
          !Number.isSafeInteger(absoluteExpiresAt) || absoluteExpiresAt <= now ||
          absoluteExpiresAt - now > 12 * 60 * 60 * 1000 ||
          !Number.isSafeInteger(idleExpiresAt) || idleExpiresAt <= now || idleExpiresAt > absoluteExpiresAt) {
        fail("INVALID_REVIEWER_SESSION");
      }
      const key = "okx-demo-reviewer-session:v1:" + sessionHash;
      return this.#storageTransaction(async storage => {
        if (await storage.get(key)) fail("REVIEWER_SESSION_ALREADY_EXISTS");
        await storage.put(key, { sessionHash, subject, createdAt, absoluteExpiresAt, idleExpiresAt, revokedAt: null });
        return { created: true };
      });
    }
    async resolveReviewerSession(input) {
      const value = input && typeof input === "object" ? input : {};
      const { sessionHash, now } = value;
      if (typeof sessionHash !== "string" || !/^[a-f0-9]{64}$/.test(sessionHash) ||
          !Number.isSafeInteger(now)) fail("INVALID_REVIEWER_SESSION_LOOKUP");
      const key = "okx-demo-reviewer-session:v1:" + sessionHash;
      return this.#storageTransaction(async storage => {
        const record = await storage.get(key);
        if (!record || record.revokedAt !== null || now >= record.idleExpiresAt ||
            now >= record.absoluteExpiresAt) return null;
        return {
          subject: record.subject,
          createdAt: record.createdAt,
          absoluteExpiresAt: record.absoluteExpiresAt,
          idleExpiresAt: record.idleExpiresAt
        };
      });
    }
    async touchReviewerSession(input) {
      const value = input && typeof input === "object" ? input : {};
      const { sessionHash, now, idleExpiresAt } = value;
      if (typeof sessionHash !== "string" || !/^[a-f0-9]{64}$/.test(sessionHash) ||
          !Number.isSafeInteger(now) || !Number.isSafeInteger(idleExpiresAt)) {
        fail("INVALID_REVIEWER_SESSION_TOUCH");
      }
      const key = "okx-demo-reviewer-session:v1:" + sessionHash;
      return this.#storageTransaction(async storage => {
        const record = await storage.get(key);
        if (!record || record.revokedAt !== null || now >= record.idleExpiresAt ||
            now >= record.absoluteExpiresAt) return null;
        const nextIdleExpiresAt = Math.min(idleExpiresAt, record.absoluteExpiresAt);
        if (nextIdleExpiresAt <= now) return null;
        const updated = { ...record, idleExpiresAt: nextIdleExpiresAt };
        await storage.put(key, updated);
        return {
          subject: updated.subject,
          createdAt: updated.createdAt,
          absoluteExpiresAt: updated.absoluteExpiresAt,
          idleExpiresAt: updated.idleExpiresAt
        };
      });
    }
    async revokeReviewerSession(input) {
      const value = input && typeof input === "object" ? input : {};
      const { sessionHash, now } = value;
      if (typeof sessionHash !== "string" || !/^[a-f0-9]{64}$/.test(sessionHash) ||
          !Number.isSafeInteger(now)) fail("INVALID_REVIEWER_SESSION_REVOCATION");
      const key = "okx-demo-reviewer-session:v1:" + sessionHash;
      return this.#storageTransaction(async storage => {
        const record = await storage.get(key);
        if (!record) return { revoked: false };
        if (record.revokedAt === null) {
          await storage.put(key, { ...record, revokedAt: now });
        }
        return { revoked: true };
      });
    }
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
    async commitRealizedPnlImportPage(input) { return this.ledger.commitRealizedPnlImportPage(input); }
    async appendEquitySnapshot(input) { return this.ledger.appendEquitySnapshot(input); }
    async recordInitialEquityBaseline(input) { return this.ledger.recordInitialEquityBaseline(input); }
    async getInitialEquityBaseline() { return this.ledger.getInitialEquityBaseline(); }
    async getLatestEquitySnapshotAt() { return this.ledger.getLatestEquitySnapshotAt(); }
    async getImportCheckpoint(streamKey) { return this.ledger.getImportCheckpoint(streamKey); }
    async getStrategyImportStreams() { return this.ledger.getStrategyImportStreams(); }
    async beginIncrementalRefresh(streamKey,committedAt) { return this.ledger.beginIncrementalRefresh(streamKey,committedAt); }
    async getIncrementalRefreshState(streamKey) { return this.ledger.getIncrementalRefreshState(streamKey); }
    async commitIncrementalPnlRefreshPage(input) { return this.ledger.commitIncrementalPnlRefreshPage(input); }
    async getRiskMetrics(input) { return this.ledger.getRiskMetrics(input); }
    async getFreeze() { return this.ledger.getFreeze(); }
  };
}
