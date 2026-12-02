const STATES = Object.freeze({
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  APPROVED: "APPROVED",
  SUBMITTING: "SUBMITTING",
  ACKNOWLEDGED: "ACKNOWLEDGED",
  REJECTED: "REJECTED",
  LOCAL_FAILED: "LOCAL_FAILED",
  EXPIRED: "EXPIRED",
  UNKNOWN: "UNKNOWN",
  PARTIALLY_FILLED: "PARTIALLY_FILLED",
  PARTIALLY_FILLED_UNPROTECTED: "PARTIALLY_FILLED_UNPROTECTED",
  FILLED: "FILLED",
  CANCELED: "CANCELED",
  PROTECTION_FAILED: "PROTECTION_FAILED"
});
const RESERVED = Object.freeze([
  "AWAITING_APPROVAL", "APPROVED", "SUBMITTING", "UNKNOWN",
  "ACKNOWLEDGED", "PARTIALLY_FILLED", "PARTIALLY_FILLED_UNPROTECTED",
  "PROTECTION_FAILED", "FILLED", "CANCELED"
]);
const TERMINAL = new Set(["REJECTED", "LOCAL_FAILED", "FILLED", "CANCELED"]);
const text = value => typeof value === "string" && value.trim().length > 0;
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonNegativeDecimalString = value => typeof value === "string" && /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value);
const positiveDecimalString = value => nonNegativeDecimalString(value) && /[1-9]/.test(value);
function compareDecimalStrings(a,b) {
  const parse=value=>{
    if(typeof value!=="string"||!/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value)) fail("INVALID_DECIMAL_STRING");
    const [whole,fraction=""]=value.split(".");
    return {units:BigInt(whole+fraction),scale:fraction.length};
  };
  const x=parse(a),y=parse(b),scale=Math.max(x.scale,y.scale);
  const left=x.units*(10n**BigInt(scale-x.scale));
  const right=y.units*(10n**BigInt(scale-y.scale));
  return left<right?-1:left>right?1:0;
}
const moneyUnits = value => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const units = Math.round(value * 100000000);
  if (!Number.isSafeInteger(units) || Math.abs(value - units / 100000000) > 1e-10) return null;
  return units;
};
const integer = value => Number.isSafeInteger(value) && value > 0;
function fail(code) { throw new Error(code); }
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
function rows(cursor) {
  if (!cursor || typeof cursor.toArray !== "function") fail("DO_SQL_CURSOR_INVALID");
  return cursor.toArray();
}
function canonicalize(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value || typeof value !== "object" || seen.has(value)) fail("INVALID_PROPOSAL");
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => canonicalize(item, seen));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail("INVALID_PROPOSAL");
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (/api.?key|secret|passphrase|signature|authorization|cookie/i.test(key)) fail("SENSITIVE_PROPOSAL_FIELD");
      const item = value[key];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") fail("INVALID_PROPOSAL");
      result[key] = canonicalize(item, seen);
    }
    return result;
  } finally { seen.delete(value); }
}
async function sha256Hex(cryptoProvider, value) {
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function") fail("WEBCRYPTO_REQUIRED");
  const digest = await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Preview-only durable intent/approval/reservation ledger.
 * This class has no exchange client, signer, credentials, or network capability.
 * Instantiate one object per opaque Demo account/risk scope.
 */
export class OkxDemoExecutionLedger {
  #approvalAuthority;

  constructor(ctx, { scopeId, cryptoProvider = globalThis.crypto, clock = () => Date.now(), approvalAuthority } = {}) {
    if (!ctx?.storage?.sql?.exec || typeof ctx.storage.transactionSync !== "function") fail("DO_SQLITE_TRANSACTION_SYNC_REQUIRED");
    if (!text(scopeId) || scopeId.length > 128) fail("INVALID_EXECUTION_SCOPE");
    if (typeof clock !== "function") fail("INVALID_LEDGER_CLOCK");
    if (!approvalAuthority || typeof approvalAuthority !== "object") fail("APPROVAL_AUTHORITY_REQUIRED");
    this.ctx = ctx;
    this.scopeId = scopeId;
    this.cryptoProvider = cryptoProvider;
    this.clock = clock;
    this.#approvalAuthority = approvalAuthority;
    const sql = ctx.storage.sql;
    const schema = [
      "CREATE TABLE IF NOT EXISTS okx_demo_execution_intents (intent_id TEXT PRIMARY KEY, scope_id TEXT NOT NULL, fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64), proposal_json TEXT NOT NULL, risk_snapshot_json TEXT NOT NULL, risk_policy_json TEXT NOT NULL, instrument_id TEXT NOT NULL, notional_usdt REAL NOT NULL CHECK(notional_usdt>0), reserved_notional_usdt REAL NOT NULL CHECK(reserved_notional_usdt>=0), client_order_id TEXT NOT NULL UNIQUE, algo_client_order_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, reviewer TEXT, approved_at INTEGER, rejected_at INTEGER, submission_claimed_at INTEGER, exchange_order_id TEXT, filled_size TEXT, protection_status TEXT NOT NULL DEFAULT 'UNVERIFIED', last_reconciled_at INTEGER, next_reconcile_at INTEGER, position_monitoring INTEGER NOT NULL DEFAULT 0 CHECK(position_monitoring IN (0,1)), post_started_at INTEGER)",
      "CREATE INDEX IF NOT EXISTS idx_okx_demo_execution_scope_state ON okx_demo_execution_intents(scope_id,state)",
      "CREATE TABLE IF NOT EXISTS okx_demo_execution_events (event_seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, intent_id TEXT NOT NULL, scope_id TEXT NOT NULL, event_type TEXT NOT NULL, occurred_at INTEGER NOT NULL, actor TEXT, fingerprint TEXT NOT NULL, details_json TEXT NOT NULL, FOREIGN KEY(intent_id) REFERENCES okx_demo_execution_intents(intent_id))",
      "CREATE INDEX IF NOT EXISTS idx_okx_demo_execution_events_intent ON okx_demo_execution_events(intent_id,event_seq)",
      "CREATE TABLE IF NOT EXISTS okx_demo_execution_reconciliations (observation_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL, scope_id TEXT NOT NULL, observed_at INTEGER NOT NULL, state TEXT NOT NULL, fingerprint TEXT NOT NULL, observation_json TEXT NOT NULL, FOREIGN KEY(intent_id) REFERENCES okx_demo_execution_intents(intent_id))",
      "CREATE INDEX IF NOT EXISTS idx_okx_demo_execution_reconciliations_intent ON okx_demo_execution_reconciliations(intent_id,observed_at,observation_id)",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_execution_reconciliations_no_update BEFORE UPDATE ON okx_demo_execution_reconciliations BEGIN SELECT RAISE(ABORT,'execution reconciliations are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_execution_reconciliations_no_delete BEFORE DELETE ON okx_demo_execution_reconciliations BEGIN SELECT RAISE(ABORT,'execution reconciliations are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_execution_events_no_update BEFORE UPDATE ON okx_demo_execution_events BEGIN SELECT RAISE(ABORT,'execution events are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_execution_events_no_delete BEFORE DELETE ON okx_demo_execution_events BEGIN SELECT RAISE(ABORT,'execution events are append-only'); END",
      "CREATE TABLE IF NOT EXISTS okx_demo_execution_freeze (scope_id TEXT PRIMARY KEY, frozen INTEGER NOT NULL CHECK(frozen IN (0,1)), reason TEXT, updated_at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS okx_demo_execution_freeze_intents (scope_id TEXT NOT NULL, intent_id TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(scope_id,intent_id))",
      "CREATE TABLE IF NOT EXISTS okx_demo_execution_scope_state (scope_id TEXT PRIMARY KEY, position_snapshot_watermark INTEGER NOT NULL DEFAULT 0)"
    ];
    for (const statement of schema) sql.exec(statement);
    const intentColumns=rows(sql.exec("PRAGMA table_info(okx_demo_execution_intents)"));
    if(!intentColumns.some(column=>column.name==="position_monitoring")) {
      sql.exec("ALTER TABLE okx_demo_execution_intents ADD COLUMN position_monitoring INTEGER NOT NULL DEFAULT 0 CHECK(position_monitoring IN (0,1))");
    }
    const postStartedAtColumnMissing=!intentColumns.some(column=>column.name==="post_started_at");
    if(postStartedAtColumnMissing) {
      sql.exec("ALTER TABLE okx_demo_execution_intents ADD COLUMN post_started_at INTEGER");
      // Existing in-flight claims predate the marker and may already have sent
      // a POST; conservatively recover them as ambiguous, never as unsent.
      sql.exec("UPDATE okx_demo_execution_intents SET post_started_at=submission_claimed_at WHERE state=? AND post_started_at IS NULL",STATES.SUBMITTING);
    }
  }

  #tx(operation) {
    return this.ctx.storage.transactionSync(() => operation(this.ctx.storage.sql));
  }
  #event(sql, { intentId, type, now, actor = null, fingerprint, details = {} }) {
    const eventId = this.cryptoProvider?.randomUUID?.();
    if (!text(eventId)) fail("SECURE_RANDOM_UNAVAILABLE");
    const json = JSON.stringify(details);
    if (new TextEncoder().encode(json).byteLength > 4096) fail("EVENT_DETAILS_TOO_LARGE");
    sql.exec("INSERT INTO okx_demo_execution_events (event_id,intent_id,scope_id,event_type,occurred_at,actor,fingerprint,details_json) VALUES (?,?,?,?,?,?,?,?)",
      eventId, intentId, this.scopeId, type, now, actor, fingerprint, json);
  }
  #intent(sql, intentId) {
    return rows(sql.exec("SELECT * FROM okx_demo_execution_intents WHERE intent_id=? AND scope_id=?", intentId, this.scopeId))[0] || null;
  }
  #frozen(sql) {
    return rows(sql.exec("SELECT frozen,reason FROM okx_demo_execution_freeze WHERE scope_id=?", this.scopeId))[0];
  }
  #maybeClearScopeFreeze(sql,now) {
    const freeze=this.#frozen(sql);
    if(freeze?.frozen!==1 || freeze.reason==="MONITOR_FAILED") return false;
    const unresolved=rows(sql.exec(
      "SELECT intent_id FROM okx_demo_execution_freeze_intents WHERE scope_id=? LIMIT 1",this.scopeId
    ));
    if(unresolved.length) return false;
    const active=rows(sql.exec(
      "SELECT intent_id FROM okx_demo_execution_intents WHERE scope_id=? AND (state IN (?,?,?,?,?,?,?,?) OR reserved_notional_usdt>0) LIMIT 1",
      this.scopeId,STATES.AWAITING_APPROVAL,STATES.APPROVED,STATES.SUBMITTING,STATES.UNKNOWN,
      STATES.ACKNOWLEDGED,STATES.PARTIALLY_FILLED,STATES.PARTIALLY_FILLED_UNPROTECTED,STATES.PROTECTION_FAILED
    ));
    if(active.length) return false;
    sql.exec("UPDATE okx_demo_execution_freeze SET frozen=0,reason=NULL,updated_at=? WHERE scope_id=? AND frozen=1",
      now,this.scopeId);
    return true;
  }
  #positionSnapshotWatermark(sql) {
    return rows(sql.exec("SELECT position_snapshot_watermark FROM okx_demo_execution_scope_state WHERE scope_id=?",this.scopeId))[0]?.position_snapshot_watermark ?? 0;
  }
  #recoverAbandoned(sql, now, timeoutMs) {
    const cutoff = now - timeoutMs;
    const abandoned = rows(sql.exec(
      "SELECT intent_id,fingerprint,post_started_at FROM okx_demo_execution_intents WHERE scope_id=? AND state=? AND submission_claimed_at<=?",
      this.scopeId,STATES.SUBMITTING,cutoff
    ));
    for (const item of abandoned) {
      if(item.post_started_at===null||item.post_started_at===undefined){
        // The durable POST-start marker is written before fetch(). A claim that
        // never reached that marker cannot have reached OKX and is safe to release.
        sql.exec("UPDATE okx_demo_execution_intents SET state=?,reserved_notional_usdt=0,next_reconcile_at=NULL WHERE intent_id=? AND state=? AND post_started_at IS NULL",
          STATES.LOCAL_FAILED,item.intent_id,STATES.SUBMITTING);
        sql.exec("DELETE FROM okx_demo_execution_freeze_intents WHERE scope_id=? AND intent_id=?",this.scopeId,item.intent_id);
        this.#maybeClearScopeFreeze(sql,now);
        this.#event(sql,{intentId:item.intent_id,type:"LOCAL_PREFLIGHT_RECOVERED",now,
          actor:"durable-restart-recovery",fingerprint:item.fingerprint,
          details:{reason:"post_start_marker_absent_no_exchange_request"}});
      } else {
        sql.exec("UPDATE okx_demo_execution_intents SET state=?,next_reconcile_at=? WHERE intent_id=? AND state=?",
          STATES.UNKNOWN,now,item.intent_id,STATES.SUBMITTING);
        sql.exec("INSERT INTO okx_demo_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=excluded.reason,updated_at=excluded.updated_at",
          this.scopeId,"SUBMISSION_RECOVERED_AS_UNKNOWN",now);
        sql.exec("INSERT INTO okx_demo_execution_freeze_intents(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?) ON CONFLICT(scope_id,intent_id) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at",
          this.scopeId,item.intent_id,"SUBMISSION_RECOVERED_AS_UNKNOWN",now);
        this.#event(sql,{intentId:item.intent_id,type:"SUBMISSION_RECOVERED_AS_UNKNOWN",now,
          actor:"durable-restart-recovery",fingerprint:item.fingerprint,
          details:{reason:"post_started_submission_outcome_not_persisted_no_retry"}});
      }
    }
    return abandoned.length;
  }

  recoverAbandonedSubmissions({now=this.clock(),timeoutMs=15000}={}) {
    if(!integer(now)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1000) fail("INVALID_SUBMISSION_RECOVERY_WINDOW");
    return this.#tx(sql=>this.#recoverAbandoned(sql,now,timeoutMs));
  }

  listReconciliationCandidates({now=this.clock(),limit=20,submissionTimeoutMs=15000}={}) {
    if(!integer(now)||!Number.isSafeInteger(limit)||limit<1||limit>50||
        !Number.isSafeInteger(submissionTimeoutMs)||submissionTimeoutMs<1000) fail("INVALID_RECONCILIATION_BATCH");
    return this.#tx(sql=>{
      this.#expireDue(sql,now);
      this.#recoverAbandoned(sql,now,submissionTimeoutMs);
      return rows(sql.exec(
        "SELECT intent_id,state,next_reconcile_at,reserved_notional_usdt FROM okx_demo_execution_intents WHERE scope_id=? AND state IN (?,?,?,?,?,?,?,?) AND (next_reconcile_at IS NULL OR next_reconcile_at<=?) AND (state NOT IN (?,?,?) OR reserved_notional_usdt>0 OR position_monitoring=1 OR EXISTS (SELECT 1 FROM okx_demo_execution_freeze_intents fi WHERE fi.scope_id=okx_demo_execution_intents.scope_id AND fi.intent_id=okx_demo_execution_intents.intent_id)) ORDER BY COALESCE(next_reconcile_at,0),created_at LIMIT ?",
        this.scopeId,"UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
        "PROTECTION_FAILED","FILLED","CANCELED","REJECTED",now,"FILLED","CANCELED","REJECTED",limit
      )).map(row=>Object.freeze({
        intentId:row.intent_id,state:row.state,nextReconcileAt:row.next_reconcile_at,
        reservedNotionalUsdt:row.reserved_notional_usdt
      }));
    });
  }

  #expireDue(sql, now) {
    const due = rows(sql.exec(
      "SELECT intent_id,fingerprint FROM okx_demo_execution_intents WHERE scope_id=? AND state IN (?,?) AND expires_at<=?",
      this.scopeId, STATES.AWAITING_APPROVAL, STATES.APPROVED, now
    ));
    for (const item of due) {
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,reserved_notional_usdt=0,next_reconcile_at=NULL WHERE intent_id=? AND state IN (?,?) AND expires_at<=?",
        STATES.EXPIRED, item.intent_id, STATES.AWAITING_APPROVAL, STATES.APPROVED, now);
      this.#event(sql, { intentId:item.intent_id, type:"EXPIRED", now, actor:"ledger-expiry", fingerprint:item.fingerprint });
    }
    if(due.length) this.#maybeClearScopeFreeze(sql,now);
    return due.length;
  }

  async createIntent({ intentId, proposal, riskDecision, now = this.clock(), expiresAt } = {}) {
    if (!text(intentId) || intentId.length > 128 || !integer(now) || !integer(expiresAt) || expiresAt <= now) fail("INVALID_EXECUTION_INTENT");
    if (!riskDecision || riskDecision.approved !== true || !riskDecision.policy || !riskDecision.snapshot) fail("RISK_APPROVAL_REQUIRED");
    const canonical = canonicalize(proposal);
    if (canonical.mode !== "demo" || canonical.product !== "SWAP" || canonical.marginMode !== "isolated" ||
        canonical.orderType !== "limit" || canonical.accountScopeId !== this.scopeId ||
        !text(canonical.instrumentId) || !text(canonical.clientOrderId) ||
        !text(canonical.algoClientOrderId) || !positive(canonical.notionalUsdt) || !positiveDecimalString(canonical.contractValue) ||
        !["long","short"].includes(canonical.direction) || !["net_mode","long_short_mode"].includes(canonical.positionMode) ||
        canonical.posSide !== (canonical.positionMode === "net_mode" ? "net" : canonical.direction) ||
        !text(canonical.orderBodyJson)) fail("INVALID_DEMO_PROPOSAL");
    let orderBody;
    try { orderBody = JSON.parse(canonical.orderBodyJson); } catch { fail("INVALID_APPROVED_ORDER_BODY"); }
    if (!orderBody || typeof orderBody !== "object" || Array.isArray(orderBody) ||
        JSON.stringify(orderBody) !== canonical.orderBodyJson ||
        orderBody.instId !== canonical.instrumentId || orderBody.tdMode !== "isolated" ||
        orderBody.ordType !== "limit" || orderBody.clOrdId !== canonical.clientOrderId ||
        orderBody.px !== canonical.px || orderBody.sz !== canonical.sz ||
        orderBody.side !== (canonical.direction === "long" ? "buy" : "sell") ||
        (canonical.positionMode === "long_short_mode" ? orderBody.posSide !== canonical.direction : orderBody.posSide !== undefined) ||
        !Array.isArray(orderBody.attachAlgoOrds) || orderBody.attachAlgoOrds.length !== 1) fail("INVALID_APPROVED_ORDER_BODY");
    const approvedAlgo = orderBody.attachAlgoOrds[0];
    if (!approvedAlgo || approvedAlgo.attachAlgoClOrdId !== canonical.algoClientOrderId ||
        approvedAlgo.tpTriggerPx !== canonical.tpTriggerPx || approvedAlgo.slTriggerPx !== canonical.slTriggerPx ||
        approvedAlgo.tpTriggerPxType !== "mark" || approvedAlgo.slTriggerPxType !== "mark" ||
        approvedAlgo.tpOrdPx !== "-1" || approvedAlgo.slOrdPx !== "-1") fail("INVALID_APPROVED_ORDER_PROTECTION");
    const proposalJson = JSON.stringify(canonical);
    const policy = canonicalize(riskDecision.policy), snapshot = canonicalize(riskDecision.snapshot);
    const riskMetrics = canonicalize(riskDecision.metrics ?? null);
    const fingerprintPayload = JSON.stringify(canonicalize({ proposal: canonical, riskPolicy: policy, riskSnapshot: snapshot, riskMetrics }));
    const fingerprint = await sha256Hex(this.cryptoProvider, fingerprintPayload);
    const riskSnapshotJson = JSON.stringify(snapshot), riskPolicyJson = JSON.stringify(policy);
    if (!positive(policy.maxAggregateExposureUsdt) || !positive(policy.capitalUsdt) ||
        !Number.isSafeInteger(policy.maxLeverage) || policy.maxLeverage < 1 ||
        !integer(policy.maxConcurrentPositions) || !positive(snapshot.equityUsdt) ||
        !integer(snapshot.observedAt) || now - snapshot.observedAt > (policy.maxSnapshotAgeMs ?? 15000) ||
        snapshot.observedAt > now || !Array.isArray(snapshot.openPositions)) fail("RISK_SNAPSHOT_STALE_OR_INVALID");
    return this.#tx(sql => {
      const transactionNow = this.clock();
      if (!integer(transactionNow)) fail("INVALID_LEDGER_CLOCK");
      if (expiresAt <= transactionNow) fail("INVALID_EXECUTION_INTENT");
      if (transactionNow - snapshot.observedAt > (policy.maxSnapshotAgeMs ?? 15000) || snapshot.observedAt > transactionNow) fail("RISK_SNAPSHOT_STALE_OR_INVALID");
      if(snapshot.observedAt <= this.#positionSnapshotWatermark(sql)) fail("RISK_SNAPSHOT_PREDATES_RECONCILED_FILL");
      this.#expireDue(sql, transactionNow);
      if (this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      if (this.#intent(sql, intentId)) fail("INTENT_ID_EXISTS");
      const open = snapshot.openPositions;
      let exposureUnits = 0, usedMarginUnits = 0, activeMarginUnits = 0;
      const instruments = new Set();
      const reservedInstruments = new Set();
      for (const p of open) {
        const positionUnits = moneyUnits(p?.notionalUsdt), marginUnits = moneyUnits(p?.marginUsdt);
        if (!p || !text(p.instrumentId) || positionUnits === null || positionUnits <= 0 || marginUnits === null || marginUnits <= 0) fail("INVALID_RECONCILED_POSITION");
        if (instruments.has(p.instrumentId)) fail("DUPLICATE_RECONCILED_POSITION");
        instruments.add(p.instrumentId); exposureUnits += positionUnits; usedMarginUnits += marginUnits;
      }
      const active = rows(sql.exec(
        "SELECT instrument_id,reserved_notional_usdt,proposal_json FROM okx_demo_execution_intents WHERE scope_id=? AND state IN (" + RESERVED.map(()=>"?").join(",") + ") AND reserved_notional_usdt>0",
        this.scopeId, ...RESERVED
      ));
      for (const r of active) {
        if (reservedInstruments.has(r.instrument_id)) fail("DUPLICATE_RESERVED_INSTRUMENT");
        const reservedUnits = moneyUnits(r.reserved_notional_usdt);
        let reservedProposal;
        try { reservedProposal = JSON.parse(r.proposal_json); } catch { fail("INVALID_STORED_RESERVATION"); }
        if (reservedUnits === null || !Number.isSafeInteger(reservedProposal?.leverage) || reservedProposal.leverage < 1 || reservedProposal.leverage > policy.maxLeverage) fail("INVALID_STORED_RESERVATION");
        const marginUnits = moneyUnits(r.reserved_notional_usdt / reservedProposal.leverage);
        if (marginUnits === null || marginUnits <= 0) fail("INVALID_STORED_RESERVATION");
        instruments.add(r.instrument_id); reservedInstruments.add(r.instrument_id); exposureUnits += reservedUnits; activeMarginUnits += marginUnits;
      }
      if (instruments.has(canonical.instrumentId)) fail(reservedInstruments.has(canonical.instrumentId) ? "DUPLICATE_RESERVED_INSTRUMENT" : "DUPLICATE_OPEN_INSTRUMENT");
      if (instruments.size >= policy.maxConcurrentPositions) fail("CONCURRENT_POSITION_LIMIT");
      const proposalUnits = moneyUnits(canonical.notionalUsdt), maxExposureUnits = moneyUnits(policy.maxAggregateExposureUsdt);
      const proposalMarginUnits = moneyUnits(canonical.notionalUsdt / canonical.leverage);
      const riskCapitalUnits = moneyUnits(Math.min(snapshot.equityUsdt, policy.capitalUsdt));
      if (proposalUnits === null || proposalUnits <= 0 || maxExposureUnits === null || exposureUnits + proposalUnits > maxExposureUnits) fail("AGGREGATE_EXPOSURE_LIMIT");
      if (proposalMarginUnits === null || proposalMarginUnits <= 0 || riskCapitalUnits === null || usedMarginUnits + activeMarginUnits + proposalMarginUnits > riskCapitalUnits) fail("AGGREGATE_MARGIN_LIMIT");
      sql.exec("INSERT INTO okx_demo_execution_intents (intent_id,scope_id,fingerprint,proposal_json,risk_snapshot_json,risk_policy_json,instrument_id,notional_usdt,reserved_notional_usdt,client_order_id,algo_client_order_id,state,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        intentId,this.scopeId,fingerprint,proposalJson,riskSnapshotJson,riskPolicyJson,canonical.instrumentId,canonical.notionalUsdt,canonical.notionalUsdt,canonical.clientOrderId,canonical.algoClientOrderId,STATES.AWAITING_APPROVAL,transactionNow,expiresAt);
      this.#event(sql,{intentId,type:"AWAITING_APPROVAL",now:transactionNow,fingerprint,details:{notionalUsdt:canonical.notionalUsdt,instrumentId:canonical.instrumentId}});
      return Object.freeze({intentId,fingerprint,state:STATES.AWAITING_APPROVAL,expiresAt});
    });
  }

  approveIntent({ intentId, fingerprint, confirmationPhrase, reviewer, authority } = {}) {
    if (authority !== this.#approvalAuthority) fail("APPROVAL_AUTHORITY_REQUIRED");
    if (!text(intentId) || !text(reviewer) || !/^[a-f0-9]{64}$/.test(fingerprint || "")) fail("INVALID_APPROVAL_REQUEST");
    return this.#tx(sql => {
      // The ledger clock is sampled inside the atomic transaction after all
      // external reviewer authentication has completed; caller timestamps are not trusted.
      const transactionNow=this.clock();
      if(!integer(transactionNow)) fail("INVALID_LEDGER_CLOCK");
      this.#expireDue(sql, transactionNow);
      if (this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (row.state === STATES.EXPIRED) return Object.freeze({approved:false,reason:"APPROVAL_EXPIRED",intentId});
      if (row.state !== STATES.AWAITING_APPROVAL) fail("INTENT_NOT_AWAITING_APPROVAL");
      if (row.fingerprint !== fingerprint || confirmationPhrase !== "APPROVE " + intentId) fail("APPROVAL_FINGERPRINT_OR_PHRASE_MISMATCH");
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,reviewer=?,approved_at=? WHERE intent_id=? AND state=? AND expires_at>?",
        STATES.APPROVED,reviewer,transactionNow,intentId,STATES.AWAITING_APPROVAL,transactionNow);
      this.#event(sql,{intentId,type:"APPROVED",now:transactionNow,actor:reviewer,fingerprint});
      return Object.freeze({approved:true,intentId,reviewer,approvedAt:transactionNow,fingerprint});
    });
  }

  rejectIntent({ intentId, fingerprint, confirmationPhrase, reviewer, authority } = {}) {
    if (authority !== this.#approvalAuthority) fail("APPROVAL_AUTHORITY_REQUIRED");
    if (!text(intentId) || !text(reviewer) || !/^[a-f0-9]{64}$/.test(fingerprint || "")) fail("INVALID_REJECTION_REQUEST");
    return this.#tx(sql => {
      const transactionNow=this.clock();
      if(!integer(transactionNow)) fail("INVALID_LEDGER_CLOCK");
      this.#expireDue(sql, transactionNow);
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (row.state === STATES.EXPIRED) return Object.freeze({rejected:false,reason:"APPROVAL_EXPIRED",intentId});
      if (row.state !== STATES.AWAITING_APPROVAL && row.state !== STATES.APPROVED) fail("INTENT_NOT_REJECTABLE");
      if (transactionNow >= row.expires_at) fail("APPROVAL_EXPIRED");
      if (row.fingerprint !== fingerprint || confirmationPhrase !== "REJECT " + intentId) fail("REJECTION_FINGERPRINT_OR_PHRASE_MISMATCH");
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,reserved_notional_usdt=0,next_reconcile_at=NULL,reviewer=?,rejected_at=? WHERE intent_id=? AND state IN (?,?) AND expires_at>?",
        STATES.REJECTED,reviewer,transactionNow,intentId,STATES.AWAITING_APPROVAL,STATES.APPROVED,transactionNow);
      this.#event(sql,{intentId,type:"REJECTED",now:transactionNow,actor:reviewer,fingerprint,details:{reason:"human_reviewer_rejected"}});
      this.#maybeClearScopeFreeze(sql,transactionNow);
      return Object.freeze({rejected:true,intentId,reviewer,rejectedAt:transactionNow});
    });
  }

  claimSubmission({ intentId, fingerprint, reconciledState, policy, now = this.clock() } = {}) {
    if (!text(intentId) || !/^[a-f0-9]{64}$/.test(fingerprint || "") || !integer(now) ||
        !reconciledState || !policy || !integer(reconciledState.observedAt) || !positive(reconciledState.equityUsdt) ||
        !Array.isArray(reconciledState.openPositions) || !positive(policy.maxAggregateExposureUsdt) || !positive(policy.capitalUsdt) ||
        !Number.isSafeInteger(policy.maxLeverage) || policy.maxLeverage < 1 ||
        !integer(policy.maxConcurrentPositions) || !Number.isSafeInteger(policy.maxSnapshotAgeMs) ||
        policy.maxSnapshotAgeMs < 1) fail("INVALID_SUBMISSION_CLAIM");
    return this.#tx(sql => {
      // Sample the trusted ledger clock inside the atomic claim transaction.
      // External leverage lookups may take time after the account snapshot was read.
      const transactionNow=this.clock();
      if(!integer(transactionNow)) fail("INVALID_LEDGER_CLOCK");
      this.#expireDue(sql, transactionNow);
      if (this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (row.state === STATES.EXPIRED) return Object.freeze({claimed:false,reason:"APPROVAL_EXPIRED",intentId});
      if (row.state !== STATES.APPROVED) fail("INTENT_NOT_APPROVED");
      if (row.fingerprint !== fingerprint) fail("SUBMISSION_FINGERPRINT_MISMATCH");
      if (transactionNow - reconciledState.observedAt > policy.maxSnapshotAgeMs || reconciledState.observedAt > transactionNow) fail("RISK_SNAPSHOT_STALE");
      if(reconciledState.observedAt <= this.#positionSnapshotWatermark(sql)) fail("RISK_SNAPSHOT_PREDATES_RECONCILED_FILL");
      const approvedPolicy = JSON.parse(row.risk_policy_json);
      if (JSON.stringify(canonicalize(policy)) !== JSON.stringify(approvedPolicy)) {
        fail("RISK_POLICY_CHANGED_AFTER_APPROVAL");
      }
      let exposureUnits = 0, usedMarginUnits = 0, activeMarginUnits = 0;
      const instruments = new Set();
      for (const p of reconciledState.openPositions) {
        const positionUnits = moneyUnits(p?.notionalUsdt), marginUnits = moneyUnits(p?.marginUsdt);
        if (!p || !text(p.instrumentId) || positionUnits === null || positionUnits <= 0 || marginUnits === null || marginUnits <= 0) fail("INVALID_RECONCILED_POSITION");
        if (instruments.has(p.instrumentId)) fail("DUPLICATE_RECONCILED_POSITION");
        instruments.add(p.instrumentId); exposureUnits += positionUnits; usedMarginUnits += marginUnits;
      }
      const active = rows(sql.exec(
        "SELECT intent_id,instrument_id,reserved_notional_usdt,proposal_json FROM okx_demo_execution_intents WHERE scope_id=? AND state IN (" + RESERVED.map(()=>"?").join(",") + ") AND reserved_notional_usdt>0",
        this.scopeId, ...RESERVED
      ));
      const reservedInstruments = new Set();
      for (const r of active) {
        if (r.intent_id === intentId) continue;
        if (reservedInstruments.has(r.instrument_id)) fail("DUPLICATE_RESERVED_INSTRUMENT");
        reservedInstruments.add(r.instrument_id);
        const reservedUnits = moneyUnits(r.reserved_notional_usdt);
        let reservedProposal;
        try { reservedProposal = JSON.parse(r.proposal_json); } catch { fail("INVALID_STORED_RESERVATION"); }
        if (reservedUnits === null || !Number.isSafeInteger(reservedProposal?.leverage) || reservedProposal.leverage < 1 || reservedProposal.leverage > policy.maxLeverage) fail("INVALID_STORED_RESERVATION");
        const marginUnits = moneyUnits(r.reserved_notional_usdt / reservedProposal.leverage);
        if (marginUnits === null || marginUnits <= 0) fail("INVALID_STORED_RESERVATION");
        instruments.add(r.instrument_id); exposureUnits += reservedUnits; activeMarginUnits += marginUnits;
      }
      if (instruments.has(row.instrument_id)) fail("DUPLICATE_OPEN_INSTRUMENT");
      if (instruments.size >= policy.maxConcurrentPositions) fail("CONCURRENT_POSITION_LIMIT");
      const rowUnits = moneyUnits(row.notional_usdt), maxExposureUnits = moneyUnits(policy.maxAggregateExposureUsdt);
      let rowProposal;
      try { rowProposal = JSON.parse(row.proposal_json); } catch { fail("INVALID_STORED_RESERVATION"); }
      if (!Number.isSafeInteger(rowProposal?.leverage) || rowProposal.leverage < 1 || rowProposal.leverage > policy.maxLeverage) fail("INVALID_STORED_RESERVATION");
      const rowMarginUnits = moneyUnits(row.reserved_notional_usdt / rowProposal.leverage);
      const riskCapitalUnits = moneyUnits(Math.min(reconciledState.equityUsdt, policy.capitalUsdt));
      if (rowUnits === null || maxExposureUnits === null || exposureUnits + rowUnits > maxExposureUnits) fail("AGGREGATE_EXPOSURE_LIMIT");
      if (rowMarginUnits === null || rowMarginUnits <= 0 || riskCapitalUnits === null || usedMarginUnits + activeMarginUnits + rowMarginUnits > riskCapitalUnits) fail("AGGREGATE_MARGIN_LIMIT");
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,submission_claimed_at=?,next_reconcile_at=? WHERE intent_id=? AND state=? AND fingerprint=?",
        STATES.SUBMITTING,transactionNow,transactionNow+15000,intentId,STATES.APPROVED,fingerprint);
      this.#event(sql,{intentId,type:"SUBMITTING",now:transactionNow,actor:"execution-coordinator",fingerprint,
        details:{reconciledAt:reconciledState.observedAt}});
      return Object.freeze({claimed:true,intentId,fingerprint,state:STATES.SUBMITTING,clOrdId:row.client_order_id});
    });
  }

  markPostStarted({intentId}={}) {
    const now=this.clock();
    if(!text(intentId)||!integer(now)) fail("INVALID_POST_START_MARKER");
    return this.#tx(sql=>{
      const row=this.#intent(sql,intentId);
      if(!row||row.state!==STATES.SUBMITTING||row.post_started_at!==null&&row.post_started_at!==undefined) fail("POST_START_MARKER_NOT_ALLOWED");
      if(this.#frozen(sql)?.frozen===1) fail("ACCOUNT_SCOPE_FROZEN");
      let proposal,riskPolicy;
      try {
        proposal=JSON.parse(row.proposal_json);
        riskPolicy=JSON.parse(row.risk_policy_json);
      } catch { fail("STORED_SUBMISSION_CONTEXT_INVALID"); }
      if(!integer(row.expires_at)||row.expires_at<=now) fail("APPROVAL_EXPIRED_AT_POST_BOUNDARY");
      if(!integer(proposal?.marketDataTimestamp)||!Number.isSafeInteger(riskPolicy?.maxMarketDataAgeMs)||
          riskPolicy.maxMarketDataAgeMs<1||proposal.marketDataTimestamp>now||
          now-proposal.marketDataTimestamp>riskPolicy.maxMarketDataAgeMs) {
        fail("MARKET_DATA_STALE_AT_POST_BOUNDARY");
      }
      const changed=sql.exec("UPDATE okx_demo_execution_intents SET post_started_at=? WHERE intent_id=? AND scope_id=? AND state=? AND post_started_at IS NULL",
        now,intentId,this.scopeId,STATES.SUBMITTING);
      if(changed?.rowsWritten!==undefined&&changed.rowsWritten!==1) fail("POST_START_MARKER_NOT_ALLOWED");
      this.#event(sql,{intentId,type:"POST_STARTED",now,actor:"execution-client",fingerprint:row.fingerprint});
      return Object.freeze({marked:true,intentId,postStartedAt:now});
    });
  }

  recordPreflightFailure({intentId,reason="LOCAL_SIGNING_FAILED",now=this.clock()}={}) {
    if(!text(intentId)||typeof reason!=="string"||!/^[A-Z0-9_]{1,64}$/.test(reason)||!integer(now)) fail("INVALID_PREFLIGHT_FAILURE");
    return this.#tx(sql=>{
      const row=this.#intent(sql,intentId);
      if(!row||row.state!==STATES.SUBMITTING||row.post_started_at!==null&&row.post_started_at!==undefined) fail("PREFLIGHT_FAILURE_NOT_ALLOWED");
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,reserved_notional_usdt=0,next_reconcile_at=NULL WHERE intent_id=? AND state=? AND post_started_at IS NULL",
        STATES.LOCAL_FAILED,intentId,STATES.SUBMITTING);
      sql.exec("DELETE FROM okx_demo_execution_freeze_intents WHERE scope_id=? AND intent_id=?",this.scopeId,intentId);
      this.#event(sql,{intentId,type:"LOCAL_PREFLIGHT_FAILED",now,actor:"execution-client",fingerprint:row.fingerprint,details:{reason}});
      this.#maybeClearScopeFreeze(sql,now);
      return Object.freeze({intentId,state:STATES.LOCAL_FAILED,scopeFrozen:this.#frozen(sql)?.frozen===1});
    });
  }

  recordSubmissionOutcome({ intentId, outcome, exchangeOrderId = null, now = this.clock() } = {}) {
    if (!text(intentId) || !["ACKNOWLEDGED","UNKNOWN"].includes(outcome) || !integer(now)) fail("INVALID_SUBMISSION_OUTCOME");
    return this.#tx(sql => {
      const row = this.#intent(sql,intentId);
      if (!row || row.state !== STATES.SUBMITTING) fail("INTENT_NOT_SUBMITTING");
      if (outcome === "ACKNOWLEDGED" && !text(exchangeOrderId)) fail("EXCHANGE_ORDER_ID_REQUIRED");
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,exchange_order_id=?,next_reconcile_at=? WHERE intent_id=? AND state=?",
        outcome,exchangeOrderId,now+1000,intentId,STATES.SUBMITTING);
      this.#event(sql,{intentId,type:outcome,now,fingerprint:row.fingerprint,
        details:{exchangeOrderId:exchangeOrderId || null}});
      if (outcome === "UNKNOWN") {
        sql.exec("INSERT INTO okx_demo_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=excluded.reason,updated_at=excluded.updated_at",
          this.scopeId,"SUBMISSION_OUTCOME_UNKNOWN",now);
        sql.exec("INSERT INTO okx_demo_execution_freeze_intents(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?) ON CONFLICT(scope_id,intent_id) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at",
          this.scopeId,intentId,"SUBMISSION_OUTCOME_UNKNOWN",now);
      }
      return Object.freeze({intentId,state:outcome,scopeFrozen:this.#frozen(sql)?.frozen===1});
    });
  }

  recordReconciliation({ intentId, observation, now = this.clock() } = {}) {
    const allowedStates = ["ACKNOWLEDGED","PARTIALLY_FILLED","FILLED","CANCELED","REJECTED","PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"];
    const nonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
    if (!text(intentId) || !observation || observation.verified !== true ||
        !allowedStates.includes(observation.state) ||
        !integer(observation.observedAt) || !integer(observation.exchangeOrderUpdatedAt) || !integer(observation.accountSnapshotAt) || !integer(now) || observation.observedAt > now || observation.exchangeOrderUpdatedAt > now || observation.accountSnapshotAt > now ||
        !integer(observation.exchangeOrderFillAt ?? observation.exchangeOrderUpdatedAt) ||
        (observation.exchangeOrderFillAt ?? observation.exchangeOrderUpdatedAt) > observation.exchangeOrderUpdatedAt ||
        (observation.positionReconciled === true && observation.accountSnapshotAt < observation.exchangeOrderUpdatedAt) ||
        typeof observation.protectionVerified !== "boolean" ||
        typeof observation.positionReconciled !== "boolean" ||
        typeof observation.parentTerminal !== "boolean" ||
        !nonNegative(observation.cumulativeFilledNotionalUsdt) ||
        !nonNegative(observation.remainingOrderNotionalUsdt) ||
        !nonNegative(observation.positionNotionalUsdt) ||
        !nonNegative(observation.reconciledFilledNotionalUsdt) ||
        !nonNegativeDecimalString(observation.filledSize)) fail("INVALID_RECONCILIATION_OBSERVATION");
    return this.#tx(sql => {
      const row = this.#intent(sql,intentId);
      const reconcilable = ["UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED","FILLED","CANCELED","REJECTED"];
      if (!row || !reconcilable.includes(row.state)) fail("INTENT_NOT_RECONCILABLE");
      const reconciliationPolicy = JSON.parse(row.risk_policy_json);
      const maxObservationAgeMs = reconciliationPolicy.maxSnapshotAgeMs ?? 15000;
      if (!Number.isSafeInteger(maxObservationAgeMs) || maxObservationAgeMs < 1 ||
          now - observation.accountSnapshotAt > maxObservationAgeMs) fail("RECONCILIATION_OBSERVATION_STALE");
      if (row.last_reconciled_at !== null && row.last_reconciled_at !== undefined &&
          observation.observedAt <= row.last_reconciled_at) fail("RECONCILIATION_TIME_REGRESSION");
      if (observation.clOrdId !== row.client_order_id) fail("RECONCILIATION_CLIENT_ID_MISMATCH");
      const transitions = {
        UNKNOWN: allowedStates,
        ACKNOWLEDGED: ["ACKNOWLEDGED","PARTIALLY_FILLED","FILLED","CANCELED","REJECTED","PROTECTION_FAILED"],
        PARTIALLY_FILLED: ["PARTIALLY_FILLED","FILLED","CANCELED","PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"],
        PARTIALLY_FILLED_UNPROTECTED: ["PARTIALLY_FILLED_UNPROTECTED","PARTIALLY_FILLED","FILLED","CANCELED","PROTECTION_FAILED"],
        PROTECTION_FAILED: ["PROTECTION_FAILED","PARTIALLY_FILLED","FILLED","CANCELED","PARTIALLY_FILLED_UNPROTECTED"],
        FILLED: ["FILLED"], CANCELED: ["CANCELED"], REJECTED: ["REJECTED"]
      };
      if (!transitions[row.state]?.includes(observation.state)) fail("INVALID_RECONCILIATION_TRANSITION");
      const cumulativeUnits = moneyUnits(observation.cumulativeFilledNotionalUsdt);
      const remainingUnits = moneyUnits(observation.remainingOrderNotionalUsdt);
      const positionUnits = moneyUnits(observation.positionNotionalUsdt);
      const reconciledFilledUnits = moneyUnits(observation.reconciledFilledNotionalUsdt);
      if (row.filled_size && compareDecimalStrings(observation.filledSize,row.filled_size)<0) {
        fail("CUMULATIVE_FILL_SIZE_REGRESSION");
      }
      const previousObservation = rows(sql.exec(
        "SELECT observation_json FROM okx_demo_execution_reconciliations WHERE scope_id=? AND intent_id=? ORDER BY observed_at DESC,observation_id DESC LIMIT 1",
        this.scopeId,intentId
      ))[0];
      let previousReconciledFilledUnits=0;
      if (previousObservation) {
        const previous = JSON.parse(previousObservation.observation_json);
        if (observation.cumulativeFilledNotionalUsdt < previous.cumulativeFilledNotionalUsdt ||
            observation.remainingOrderNotionalUsdt > previous.remainingOrderNotionalUsdt ||
            observation.reconciledFilledNotionalUsdt < previous.reconciledFilledNotionalUsdt) {
          fail("RECONCILIATION_EXPOSURE_REGRESSION");
        }
        previousReconciledFilledUnits=moneyUnits(previous.reconciledFilledNotionalUsdt);
        if(previousReconciledFilledUnits===null) fail("INVALID_PREVIOUS_RECONCILIATION");
      }
      const approvedUnits = moneyUnits(row.notional_usdt);
      if (cumulativeUnits === null || remainingUnits === null || positionUnits === null || reconciledFilledUnits === null || approvedUnits === null ||
          cumulativeUnits + remainingUnits > approvedUnits ||
          reconciledFilledUnits > cumulativeUnits ||
          observation.positionReconciled === true && reconciledFilledUnits !== cumulativeUnits) fail("RECONCILIATION_NOTIONAL_MISMATCH");
      const cumulativeFilled = cumulativeUnits / 100000000;
      const remainingOrder = remainingUnits / 100000000;
      const positionNotional = positionUnits / 100000000;
      let next = observation.state;
      const hasExposure = cumulativeFilled > 0 || positionNotional > 0;
      if (["FILLED","CANCELED","REJECTED"].includes(next) && observation.parentTerminal !== true) {
        fail("TERMINAL_PARENT_NOT_VERIFIED");
      }
      if (!["FILLED","CANCELED","REJECTED"].includes(next) && observation.parentTerminal === true) {
        fail("NONTERMINAL_STATE_HAS_TERMINAL_PARENT");
      }
      if (["FILLED","CANCELED","REJECTED"].includes(next) && remainingUnits !== 0) {
        fail("TERMINAL_ORDER_HAS_REMAINING_NOTIONAL");
      }
      if (next === "FILLED" && cumulativeUnits === 0) fail("FILLED_ORDER_HAS_ZERO_FILL");
      if (next === "REJECTED" && hasExposure) fail("REJECTED_ORDER_HAS_FILLED_EXPOSURE");
      if (next === "PARTIALLY_FILLED" && observation.protectionVerified !== true) {
        next = "PARTIALLY_FILLED_UNPROTECTED";
      }
      const verifiedFlatTerminal = observation.parentTerminal === true && observation.positionReconciled === true && positionNotional === 0;
      if (hasExposure && observation.protectionVerified !== true && !verifiedFlatTerminal &&
          ["ACKNOWLEDGED","FILLED","CANCELED"].includes(next)) next = "PROTECTION_FAILED";
      const safeToUnfreeze = ["FILLED","CANCELED","REJECTED"].includes(next) &&
        observation.parentTerminal === true &&
        observation.positionReconciled === true && reconciledFilledUnits === cumulativeUnits &&
        (positionNotional === 0 || observation.protectionVerified === true);
      const unreflectedUnits = Math.max(0, cumulativeUnits - reconciledFilledUnits);
      const reservation = (remainingUnits + unreflectedUnits) / 100000000;
      if(reconciledFilledUnits > previousReconciledFilledUnits && reservation < row.reserved_notional_usdt) {
        sql.exec("INSERT INTO okx_demo_execution_scope_state(scope_id,position_snapshot_watermark) VALUES(?,?) ON CONFLICT(scope_id) DO UPDATE SET position_snapshot_watermark=MAX(position_snapshot_watermark,excluded.position_snapshot_watermark)",
          this.scopeId,observation.accountSnapshotAt);
      }
      const positionMonitoring = positionNotional > 0 ? 1 : 0;
      sql.exec("UPDATE okx_demo_execution_intents SET state=?,filled_size=?,reserved_notional_usdt=?,protection_status=?,last_reconciled_at=?,next_reconcile_at=?,position_monitoring=? WHERE intent_id=?",
        next,observation.filledSize,reservation,
        observation.protectionVerified?"VERIFIED":"UNVERIFIED",observation.observedAt,
        (!["FILLED","CANCELED","REJECTED"].includes(next) || reservation>0 || positionMonitoring===1 || this.#frozen(sql)?.frozen===1) ? now+5000 : null,
        positionMonitoring,intentId);
      if (["PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"].includes(next) ||
          !safeToUnfreeze && ["PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"].includes(row.state)) {
        sql.exec("INSERT INTO okx_demo_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=excluded.reason,updated_at=excluded.updated_at",
          this.scopeId,next,now);
      }
      const observationId = this.cryptoProvider?.randomUUID?.();
      if (!text(observationId)) fail("SECURE_RANDOM_UNAVAILABLE");
      const observationJson = JSON.stringify({
        clOrdId:observation.clOrdId,state:next,observedAt:observation.observedAt,
        exchangeOrderFillAt:observation.exchangeOrderFillAt ?? observation.exchangeOrderUpdatedAt,
        exchangeOrderUpdatedAt:observation.exchangeOrderUpdatedAt,accountSnapshotAt:observation.accountSnapshotAt,
        filledSize:observation.filledSize,cumulativeFilledNotionalUsdt:cumulativeFilled,
        reconciledFilledNotionalUsdt:reconciledFilledUnits / 100000000,
        remainingOrderNotionalUsdt:remainingOrder,positionNotionalUsdt:positionNotional,
        positionReconciled:observation.positionReconciled,protectionVerified:observation.protectionVerified,
        parentTerminal:observation.parentTerminal
      });
      sql.exec("INSERT INTO okx_demo_execution_reconciliations (observation_id,intent_id,scope_id,observed_at,state,fingerprint,observation_json) VALUES (?,?,?,?,?,?,?)",
        observationId,intentId,this.scopeId,observation.observedAt,next,row.fingerprint,observationJson);
      this.#event(sql,{intentId,type:"RECONCILED_"+next,now,actor:"read-only-exchange-observation",fingerprint:row.fingerprint,
        details:{observedAt:observation.observedAt,filledSize:observation.filledSize,
          cumulativeFilledNotionalUsdt:cumulativeFilled,remainingOrderNotionalUsdt:remainingOrder,
          positionNotionalUsdt:positionNotional,reconciledFilledNotionalUsdt:reconciledFilledUnits / 100000000,positionReconciled:observation.positionReconciled,
          protectionVerified:observation.protectionVerified}});
      if (safeToUnfreeze) {
        // Terminal exchange evidence resolves this intent's freeze ownership.
        // Other active intents keep the scope frozen independently; they must
        // not depend on a dormant terminal intent remaining in the retry batch.
        sql.exec("DELETE FROM okx_demo_execution_freeze_intents WHERE scope_id=? AND intent_id=?",this.scopeId,intentId);
        this.#maybeClearScopeFreeze(sql,now);
        // Keep a durable deadline when the verified terminal intent still owns
        // an open position; otherwise its reconciliation alarm can be dropped.
        sql.exec("UPDATE okx_demo_execution_intents SET next_reconcile_at=NULL WHERE intent_id=? AND reserved_notional_usdt=0 AND position_monitoring=0",intentId);
      }
      return Object.freeze({intentId,state:next,scopeFrozen:this.#frozen(sql)?.frozen===1,reservedNotionalUsdt:reservation});
    });
  }

  deferReconciliation({intentId,reason="ORDER_LOOKUP_NOT_FOUND",now=this.clock(),retryAfterMs=15000}={}) {
    if(!text(intentId)||typeof reason!=="string"||!/^[A-Z0-9_]{1,64}$/.test(reason)||
        !integer(now)||!Number.isSafeInteger(retryAfterMs)||retryAfterMs<1000||retryAfterMs>60000) {
      fail("INVALID_RECONCILIATION_DEFER");
    }
    return this.#tx(sql=>{
      const row=this.#intent(sql,intentId);
      if(!row||!["UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
        "PROTECTION_FAILED","FILLED","CANCELED","REJECTED"].includes(row.state)) fail("INTENT_NOT_RECONCILABLE");
      const next=now+retryAfterMs;
      sql.exec("UPDATE okx_demo_execution_intents SET next_reconcile_at=? WHERE intent_id=?",next,intentId);
      this.#event(sql,{intentId,type:"RECONCILIATION_DEFERRED",now,actor:"read-only-reconciler",
        fingerprint:row.fingerprint,details:{reason,retryAfterMs}});
      return Object.freeze({intentId,nextReconcileAt:next});
    });
  }

  getNextReconciliationAt() {
    const row=rows(this.ctx.storage.sql.exec(
      "SELECT MIN(next_reconcile_at) AS next_at FROM okx_demo_execution_intents WHERE scope_id=? AND next_reconcile_at IS NOT NULL AND state IN (?,?,?,?,?,?,?,?,?) AND (state NOT IN (?,?,?) OR reserved_notional_usdt>0 OR position_monitoring=1 OR EXISTS (SELECT 1 FROM okx_demo_execution_freeze_intents fi WHERE fi.scope_id=okx_demo_execution_intents.scope_id AND fi.intent_id=okx_demo_execution_intents.intent_id))",
      this.scopeId,"SUBMITTING","UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
      "PROTECTION_FAILED","FILLED","CANCELED","REJECTED","FILLED","CANCELED","REJECTED"
    ))[0];
    return row?.next_at ?? null;
  }

  freezeScope({ intentId, reason, now = this.clock() } = {}) {
    if (!text(intentId) || typeof reason !== "string" || !/^[A-Z0-9_]{1,64}$/.test(reason) || !integer(now)) {
      fail("INVALID_SCOPE_FREEZE_REQUEST");
    }
    return this.#tx(sql => {
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      sql.exec("INSERT INTO okx_demo_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=excluded.reason,updated_at=excluded.updated_at",
        this.scopeId,reason,now);
      sql.exec("INSERT INTO okx_demo_execution_freeze_intents(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?) ON CONFLICT(scope_id,intent_id) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at",
        this.scopeId,intentId,reason,now);
      sql.exec("UPDATE okx_demo_execution_intents SET next_reconcile_at=? WHERE intent_id=?",now+5000,intentId);
      this.#event(sql,{intentId,type:"SCOPE_FROZEN",now,actor:"execution-monitor",fingerprint:row.fingerprint,details:{reason}});
      return Object.freeze({frozen:true,reason});
    });
  }

  freezeScopeForMonitorFailure({now=this.clock()}={}) {
    if(!integer(now)) fail("INVALID_MONITOR_FAILURE_FREEZE");
    return this.#tx(sql=>{
      sql.exec("INSERT INTO okx_demo_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=excluded.reason,updated_at=excluded.updated_at",
        this.scopeId,"MONITOR_FAILED",now);
      return Object.freeze({frozen:true,reason:"MONITOR_FAILED"});
    });
  }

  clearMonitorFailureFreeze({now=this.clock()}={}) {
    if(!integer(now)) fail("INVALID_MONITOR_FAILURE_RECOVERY");
    return this.#tx(sql=>{
      const freeze=this.#frozen(sql);
      if(freeze?.frozen!==1||freeze.reason!=="MONITOR_FAILED") return false;
      const unresolved=rows(sql.exec(
        "SELECT intent_id FROM okx_demo_execution_freeze_intents WHERE scope_id=? LIMIT 1",this.scopeId
      ));
      if(unresolved.length) return false;
      sql.exec("UPDATE okx_demo_execution_freeze SET frozen=0,reason=NULL,updated_at=? WHERE scope_id=? AND frozen=1 AND reason=?",
        now,this.scopeId,"MONITOR_FAILED");
      return true;
    });
  }

  getIntent(intentId) {
    if (!text(intentId)) fail("INVALID_INTENT_ID");
    const row = this.#intent(this.ctx.storage.sql,intentId);
    if (!row) return null;
    return Object.freeze({...row,proposal:deepFreeze(JSON.parse(row.proposal_json)),proposal_json:undefined});
  }
  getEvents(intentId) {
    if (!text(intentId)) fail("INVALID_INTENT_ID");
    return rows(this.ctx.storage.sql.exec("SELECT event_id,intent_id,event_type,occurred_at,actor,fingerprint,details_json FROM okx_demo_execution_events WHERE scope_id=? AND intent_id=? ORDER BY event_seq",
      this.scopeId,intentId)).map(r=>({...r,details:JSON.parse(r.details_json),details_json:undefined}));
  }
  getReconciliations(intentId) {
    if (!text(intentId)) fail("INVALID_INTENT_ID");
    return rows(this.ctx.storage.sql.exec("SELECT observation_id,intent_id,observed_at,state,fingerprint,observation_json FROM okx_demo_execution_reconciliations WHERE scope_id=? AND intent_id=? ORDER BY observed_at,observation_id",
      this.scopeId,intentId)).map(r=>({...r,observation:JSON.parse(r.observation_json),observation_json:undefined}));
  }
  getFreeze() {
    const row=this.#frozen(this.ctx.storage.sql);
    return Object.freeze({frozen:row?.frozen===1,reason:row?.reason ?? null});
  }
}

export { STATES as OKX_DEMO_EXECUTION_STATES };
