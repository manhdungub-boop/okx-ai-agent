import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAX_INCREMENTAL_REFRESH_AGE_MS = 15 * 60 * 1000;

const migrationPath = fileURLToPath(new URL("../migrations/002_strategy_ledger.sql", import.meta.url));
const migrationSql = readFileSync(migrationPath, "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/003_import_checkpoints.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/004_account_bills_ledger.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/005_positions_history_ledger.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/006_positions_history_versions.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/007_positions_history_refresh_state_machine.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/008_demo_cash_balance_snapshots.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/010_positions_history_refresh_legacy_state.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/011_incremental_history_refresh.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/012_baseline_high_water_bill_id.sql", import.meta.url)), "utf8") + "\n" + readFileSync(fileURLToPath(new URL("../migrations/013_demo_history_recovery.sql", import.meta.url)), "utf8");
const recoveryCountsMigration = readFileSync(fileURLToPath(new URL("../migrations/014_demo_history_recovery_counts.sql", import.meta.url)), "utf8");
const validText = value => typeof value === "string" && value.trim().length > 0;
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const validFinite = value => typeof value === "number" && Number.isFinite(value);
function matchesLiveHistoryGap(row,state) {
  return !!row && row.stream_key===state.streamKey && row.status==="HISTORY_GAP" &&
    row.last_successful_high_water_bill_id===state.lastSuccessfulHighWaterBillId &&
    row.target_high_water_bill_id===state.targetHighWaterBillId &&
    row.in_progress_after_bill_id===state.inProgressAfterBillId &&
    row.cycle_max_bill_id===state.cycleMaxBillId &&
    row.cycle_started_at===state.cycleStartedAt &&
    row.updated_at===state.updatedAt &&
    row.pages_committed===state.pagesCommitted &&
    row.rows_committed===state.rowsCommitted;
}
const safeDetails = value => {
  if (value === undefined) return "{}";
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_LEDGER_DETAILS");
  const json = JSON.stringify(value);
  if (typeof json !== "string" || Buffer.byteLength(json) > 8192) throw new Error("INVALID_LEDGER_DETAILS");
  return json;
};

export class SqliteStrategyLedger {
  #db;
  #clock;
  #recoveryAuthority;

  constructor({ filename, clock = () => Date.now(), recoveryAuthority = null } = {}) {
    if (!validText(filename)) throw new Error("INVALID_DATABASE_FILENAME");
    if (typeof clock !== "function") throw new Error("INVALID_LEDGER_CLOCK");
    this.#clock = clock;
    this.#recoveryAuthority = recoveryAuthority;
    this.#db = new DatabaseSync(filename);
    this.#db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.#db.exec(migrationSql);
    this.#transaction(() => {
      const recoveryColumns = this.#db.prepare("PRAGMA table_info(demo_history_recovery_attestations)").all();
      if (!recoveryColumns.some(column => column.name === "recovered_rows")) {
        this.#db.exec(recoveryCountsMigration);
      }
    });
  }

  close() { this.#db.close(); }

  #assertRecoveryAuthority(authority) {
    if (!this.#recoveryAuthority || authority !== this.#recoveryAuthority) {
      throw new Error("RECOVERY_SERVICE_AUTHORITY_REQUIRED");
    }
  }

  #transaction(operation) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #appendRecord(record) {
      const prior = this.#db.prepare("SELECT * FROM strategy_ledger_events WHERE event_id = ?").get(record.eventId);
      if (prior) {
        const same = prior.event_type === record.eventType &&
          prior.occurred_at === record.occurredAt &&
          prior.pnl_usdt === record.pnlUsdt &&
          prior.equity_usdt === record.equityUsdt &&
          prior.source === record.source &&
          prior.source_ref === record.sourceRef &&
          prior.details_json === record.detailsJson;
        if (!same) throw new Error("LEDGER_EVENT_ID_COLLISION");
        return { appended: false, duplicate: true, eventId: record.eventId };
      }
      this.#db.prepare(`
        INSERT INTO strategy_ledger_events
          (event_id, event_type, occurred_at, pnl_usdt, equity_usdt, source, source_ref, details_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(record.eventId, record.eventType, record.occurredAt, record.pnlUsdt,
        record.equityUsdt, record.source, record.sourceRef, record.detailsJson);
      return { appended: true, duplicate: false, eventId: record.eventId };
  }

  #append(record) { return this.#transaction(() => this.#appendRecord(record)); }

  appendRealizedPnl({ eventId, occurredAt, pnlUsdt, source, sourceRef, details } = {}) {
    if (!validText(eventId) || !validTime(occurredAt) || !validFinite(pnlUsdt) ||
        !validText(source) || !validText(sourceRef)) throw new Error("INVALID_REALIZED_PNL_EVENT");
    return this.#append({
      eventId, eventType: "realized_pnl", occurredAt, pnlUsdt, equityUsdt: null,
      source, sourceRef, detailsJson: safeDetails(details)
    });
  }


  /**
   * Atomically appends one fully fetched import page and advances its cursor.
   * A crash commits both ledger rows and checkpoint, or neither.
   */
  commitRealizedPnlImportPage({ streamKey, events, cursorBillId, complete, committedAt, baselineHighWaterBillId } = {}) {
    if (!validText(streamKey) || !/^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey) ||
        !Array.isArray(events) || !Number.isSafeInteger(committedAt) || committedAt < 0 ||
        typeof complete !== "boolean" ||
        (!complete && cursorBillId === null) || (events.length > 0 && cursorBillId === null) ||
        (cursorBillId !== null && (typeof cursorBillId !== "string" || !/^\d{1,24}$/.test(cursorBillId))) ||
        (baselineHighWaterBillId !== undefined && (typeof baselineHighWaterBillId !== "string" || !/^\d{1,24}$/.test(baselineHighWaterBillId)))) {
      throw new Error("INVALID_IMPORT_CHECKPOINT");
    }
    const [, sourceKind, symbol] = streamKey.match(/^(okx_demo_(?:fills|funding)):(BTC|ETH)-USDT-SWAP$/);
    const instrumentId = `${symbol}-USDT-SWAP`;
    const normalized = events.map(event => {
      if (!event || event.source !== sourceKind || event.details?.instrumentId !== instrumentId ||
          !validText(event.eventId) || !validTime(event.occurredAt) || !validFinite(event.pnlUsdt) ||
          !validText(event.sourceRef)) throw new Error("IMPORT_EVENT_STREAM_MISMATCH");
      return {
        eventId: event.eventId, eventType: "realized_pnl", occurredAt: event.occurredAt,
        pnlUsdt: event.pnlUsdt, equityUsdt: null, source: event.source,
        sourceRef: event.sourceRef, detailsJson: safeDetails(event.details)
      };
    });
    const refs = new Set();
    for (const event of normalized) {
      const key = event.source + "\\u0000" + event.sourceRef;
      if (refs.has(key)) throw new Error("IMPORT_PAGE_DUPLICATE_SOURCE_REF");
      refs.add(key);
    }

    return this.#transaction(() => {
      const prior = this.#db.prepare("SELECT * FROM strategy_import_checkpoints WHERE stream_key = ?").get(streamKey);
      if (prior?.complete) throw new Error("IMPORT_STREAM_ALREADY_COMPLETE");
      const priorBaseline = this.#db.prepare("SELECT bill_id FROM strategy_import_baseline_high_water WHERE stream_key = ?").get(streamKey);
      if (priorBaseline && baselineHighWaterBillId !== undefined && priorBaseline.bill_id !== baselineHighWaterBillId) {
        throw new Error("IMPORT_BASELINE_HIGH_WATER_IMMUTABLE");
      }
      if (prior?.cursor_bill_id && cursorBillId !== null &&
          BigInt(cursorBillId) >= BigInt(prior.cursor_bill_id)) {
        throw new Error("IMPORT_CURSOR_NOT_ADVANCING");
      }
      if (prior?.cursor_bill_id && cursorBillId === null && !complete) {
        throw new Error("IMPORT_CURSOR_REQUIRED");
      }
      if (!prior && cursorBillId === null && events.length > 0) {
        throw new Error("IMPORT_CURSOR_REQUIRED");
      }

      const results = normalized.map(event => this.#appendRecord(event));
      const pagesCommitted = (prior?.pages_committed ?? 0) + 1;
      const rowsCommitted = (prior?.rows_committed ?? 0) + results.filter(x => x.appended).length;
      this.#db.prepare(`
        INSERT INTO strategy_import_checkpoints
          (stream_key, cursor_bill_id, complete, updated_at, pages_committed, rows_committed)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(stream_key) DO UPDATE SET
          cursor_bill_id=excluded.cursor_bill_id, complete=excluded.complete,
          updated_at=excluded.updated_at, pages_committed=excluded.pages_committed,
          rows_committed=excluded.rows_committed
      `).run(streamKey, cursorBillId, complete ? 1 : 0, committedAt, pagesCommitted, rowsCommitted);
      const effectiveBaselineHighWaterBillId=baselineHighWaterBillId??priorBaseline?.bill_id??
        (!prior&&complete&&events.length===0?"0":undefined);
      if (!priorBaseline && effectiveBaselineHighWaterBillId !== undefined) {
        this.#db.prepare("INSERT INTO strategy_import_baseline_high_water (stream_key,bill_id) VALUES (?,?)")
          .run(streamKey, effectiveBaselineHighWaterBillId);
      }
      this.#db.prepare(`
        INSERT INTO strategy_import_checkpoint_audit
          (stream_key, cursor_bill_id, complete, committed_at, page_rows, pages_committed, rows_committed)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(streamKey, cursorBillId, complete ? 1 : 0, committedAt,
        normalized.length, pagesCommitted, rowsCommitted);
      return Object.freeze({
        streamKey, pagesCommitted, rowsCommitted, appended: results.filter(x => x.appended).length,
        duplicates: results.filter(x => x.duplicate).length, complete, cursorBillId
      });
    });
  }

  /**
   * Atomically stores a positions-history page and advances its uTime cursor.
   * Position-history rows are aggregate audit records, never PnL ledger events.
   */
  commitPositionsHistoryImportPage({ streamKey, records, cursorUTime, complete, committedAt } = {}) {
    const match = typeof streamKey === "string" &&
      streamKey.match(/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/);
    if (!match || !Array.isArray(records) || !Number.isSafeInteger(committedAt) ||
        committedAt < 0 || typeof complete !== "boolean" ||
        (cursorUTime !== null && (typeof cursorUTime !== "string" || !/^\d{13}$/.test(cursorUTime))) ||
        (records.length > 0 && cursorUTime === null) || (!complete && cursorUTime === null)) {
      throw new Error("INVALID_POSITIONS_HISTORY_CHECKPOINT");
    }
    const instrumentId = match[1] + "-USDT-SWAP";
    const normalized = records.map(row => {
      if (!row || row.instType !== "SWAP" || row.instId !== instrumentId ||
          row.mgnMode !== "isolated" || !validText(row.posId) || row.posId.length > 128 ||
          typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime) ||
          !Number.isSafeInteger(Number(row.uTime))) throw new Error("INVALID_POSITIONS_HISTORY_RECORD");
      const rawJson = JSON.stringify(row);
      if (typeof rawJson !== "string" || Buffer.byteLength(rawJson) > 16384) throw new Error("POSITIONS_HISTORY_RECORD_TOO_LARGE");
      return { posId: row.posId, updatedAt: Number(row.uTime), uTime: row.uTime, rawJson };
    });
    let priorTime;
    const pageIds = new Set();
    for (const row of normalized) {
      if (priorTime !== undefined && row.updatedAt > priorTime) throw new Error("POSITIONS_HISTORY_PAGE_ORDER_INVALID");
      if (pageIds.has(row.posId)) throw new Error("POSITIONS_HISTORY_PAGE_DUPLICATE_ID");
      pageIds.add(row.posId); priorTime = row.updatedAt;
    }
    if (normalized.length > 0 && normalized.at(-1).uTime !== cursorUTime) throw new Error("POSITIONS_HISTORY_CURSOR_MUST_MATCH_OLDEST_ROW");
    return this.#transaction(() => {
      const prior = this.#db.prepare("SELECT * FROM okx_demo_positions_history_checkpoints WHERE stream_key = ?").get(streamKey);
      if (prior?.complete) throw new Error("POSITIONS_HISTORY_STREAM_ALREADY_COMPLETE");
      if (prior?.cursor_u_time && cursorUTime !== null && Number(cursorUTime) >= Number(prior.cursor_u_time) && !(complete && records.length === 0 && cursorUTime === prior.cursor_u_time)) throw new Error("POSITIONS_HISTORY_CURSOR_NOT_ADVANCING");
      if (prior?.cursor_u_time && cursorUTime === null) throw new Error("POSITIONS_HISTORY_CURSOR_REQUIRED");
      const insert = this.#db.prepare("INSERT INTO okx_demo_positions_history (inst_id, pos_id, updated_at, raw_json) VALUES (?, ?, ?, ?)");
      for (const row of normalized) {
        try { insert.run(instrumentId, row.posId, row.updatedAt, row.rawJson); }
        catch (error) { if (String(error?.message ?? "").includes("UNIQUE constraint failed")) throw new Error("POSITIONS_HISTORY_RECORD_ALREADY_IMPORTED"); throw error; }
      }
      const pagesCommitted = (prior?.pages_committed ?? 0) + 1;
      const rowsCommitted = (prior?.rows_committed ?? 0) + normalized.length;
      const finalCursor = cursorUTime ?? prior?.cursor_u_time ?? null;
      this.#db.prepare(`INSERT INTO okx_demo_positions_history_checkpoints
        (stream_key, cursor_u_time, complete, updated_at, pages_committed, rows_committed)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(stream_key) DO UPDATE SET
        cursor_u_time=excluded.cursor_u_time, complete=excluded.complete, updated_at=excluded.updated_at,
        pages_committed=excluded.pages_committed, rows_committed=excluded.rows_committed`)
        .run(streamKey, finalCursor, complete ? 1 : 0, committedAt, pagesCommitted, rowsCommitted);
      this.#db.prepare(`INSERT INTO okx_demo_positions_history_checkpoint_audit
        (stream_key, cursor_u_time, complete, committed_at, page_rows, pages_committed, rows_committed)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(streamKey, finalCursor, complete ? 1 : 0, committedAt, normalized.length, pagesCommitted, rowsCommitted);
      return Object.freeze({ streamKey, pagesCommitted, rowsCommitted, appended: normalized.length, complete, cursorUTime: finalCursor });
    });
  }

  getPositionsHistoryCheckpoint(streamKey) {
    if (typeof streamKey !== "string" || !/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/.test(streamKey)) throw new Error("INVALID_POSITIONS_HISTORY_STREAM_KEY");
    const row = this.#db.prepare("SELECT * FROM okx_demo_positions_history_checkpoints WHERE stream_key = ?").get(streamKey);
    if (!row) return null;
    return Object.freeze({ streamKey: row.stream_key, cursorUTime: row.cursor_u_time, complete: row.complete === 1, updatedAt: row.updated_at, pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed });
  }

  getPositionsHistoryCheckpointAudit(streamKey) {
    if (typeof streamKey !== "string" || !/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/.test(streamKey)) throw new Error("INVALID_POSITIONS_HISTORY_STREAM_KEY");
    return this.#db.prepare("SELECT * FROM okx_demo_positions_history_checkpoint_audit WHERE stream_key = ? ORDER BY audit_id").all(streamKey).map(row => ({
      streamKey: row.stream_key, cursorUTime: row.cursor_u_time, complete: row.complete === 1, committedAt: row.committed_at,
      pageRows: row.page_rows, pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed
    }));
  }

  getPositionsHistoryBaselineHighWater(instId) {
    if (!["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(instId)) throw new Error("INSTRUMENT_NOT_ALLOWED");
    return this.getPositionsHistoryHighWater(instId);
  }

  beginPositionsHistoryRefresh({ streamKey, targetHighWaterUTime, startedAt } = {}) {
    if (typeof streamKey !== "string" || !/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/.test(streamKey) ||
        typeof targetHighWaterUTime !== "string" || !/^\d{13}$/.test(targetHighWaterUTime) || !validTime(startedAt)) {
      throw new Error("INVALID_POSITIONS_HISTORY_REFRESH_START");
    }
    return this.#transaction(() => {
      const prior = this.#db.prepare("SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(streamKey);
      if (prior?.status === "HISTORY_GAP") throw new Error("POSITIONS_HISTORY_REFRESH_GAP_REQUIRES_OPERATOR_RECOVERY");
      if (prior?.status === "RUNNING") {
        if (prior.target_high_water_u_time !== targetHighWaterUTime) throw new Error("POSITIONS_HISTORY_REFRESH_TARGET_CHANGED");
        return Object.freeze({
          streamKey, status: "RUNNING", targetHighWaterUTime: prior.target_high_water_u_time,
          inProgressAfterUTime: prior.in_progress_after_u_time, cycleMaxUTime: prior.cycle_max_u_time,
          lastSuccessfulHighWaterUTime: prior.last_successful_high_water_u_time
        });
      }
      const instId = streamKey.endsWith("BTC-USDT-SWAP") ? "BTC-USDT-SWAP" : "ETH-USDT-SWAP";
      const baseline = this.getPositionsHistoryBaselineHighWater(instId);
      const lastSuccess = prior?.last_successful_high_water_u_time ?? baseline;
      if (!lastSuccess || lastSuccess !== targetHighWaterUTime) {
        throw new Error("POSITIONS_HISTORY_REFRESH_TARGET_NOT_LAST_SUCCESSFUL");
      }
      this.#db.prepare(`
        INSERT INTO okx_demo_positions_history_refresh_cycles
          (stream_key, high_water_u_time, updated_at, pages_committed, rows_committed,
           last_successful_high_water_u_time, target_high_water_u_time,
           in_progress_after_u_time, cycle_max_u_time, status, cycle_started_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'RUNNING', ?)
        ON CONFLICT(stream_key) DO UPDATE SET
          target_high_water_u_time=excluded.target_high_water_u_time,
          in_progress_after_u_time=NULL, cycle_max_u_time=NULL, status='RUNNING',
          cycle_started_at=excluded.cycle_started_at, updated_at=excluded.updated_at
      `).run(streamKey, lastSuccess, startedAt, prior?.pages_committed ?? 0,
        prior?.rows_committed ?? 0, lastSuccess, targetHighWaterUTime, startedAt);
      return Object.freeze({
        streamKey, status: "RUNNING", targetHighWaterUTime,
        inProgressAfterUTime: null, cycleMaxUTime: null,
        lastSuccessfulHighWaterUTime: lastSuccess
      });
    });
  }

  commitPositionsHistoryRefreshPage({
    streamKey, records, targetHighWaterUTime, nextAfterUTime, reachedTarget = false, committedAt
  } = {}) {
    const match = typeof streamKey === "string" &&
      streamKey.match(/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/);
    if (!match || !Array.isArray(records) || !validTime(committedAt)) {
      throw new Error("INVALID_POSITIONS_HISTORY_REFRESH_PAGE");
    }
    const instId = match[1] + "-USDT-SWAP";
    const normalized = records.map(row => {
      if (!row || row.instType !== "SWAP" || row.instId !== instId || row.mgnMode !== "isolated" ||
          !validText(row.posId) || row.posId.length > 128 || typeof row.uTime !== "string" ||
          !/^\d{13}$/.test(row.uTime) || !Number.isSafeInteger(Number(row.uTime))) {
        throw new Error("INVALID_POSITIONS_HISTORY_REFRESH_RECORD");
      }
      const rawJson = JSON.stringify(row);
      if (typeof rawJson !== "string" || Buffer.byteLength(rawJson) > 16384) {
        throw new Error("POSITIONS_HISTORY_RECORD_TOO_LARGE");
      }
      return { posId: row.posId, updatedAt: Number(row.uTime), uTime: row.uTime, rawJson };
    });
    let priorTime;
    const pageKeys = new Set();
    for (const row of normalized) {
      if (priorTime !== undefined && row.updatedAt > priorTime) {
        throw new Error("POSITIONS_HISTORY_PAGE_ORDER_INVALID");
      }
      const key = row.posId + "\u0000" + row.uTime;
      if (pageKeys.has(key)) throw new Error("POSITIONS_HISTORY_PAGE_DUPLICATE_VERSION");
      pageKeys.add(key);
      priorTime = row.updatedAt;
    }

    // Backward-compatible append-only API for existing callers. The bounded
    // state machine supplies targetHighWaterUTime and uses the stricter path below.
    if (targetHighWaterUTime === undefined && nextAfterUTime === undefined) {
      return this.#transaction(() => {
        const prior = this.#db.prepare("SELECT * FROM okx_demo_positions_history_refresh_state WHERE stream_key=?").get(streamKey);
        const cycle = this.#db.prepare("SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(streamKey);
        if (cycle && cycle.status !== "COMPLETE") throw new Error("POSITIONS_HISTORY_REFRESH_CYCLE_ACTIVE");
        const insert = this.#db.prepare("INSERT INTO okx_demo_positions_history_versions (inst_id,pos_id,updated_at,raw_json) VALUES (?,?,?,?) ON CONFLICT(inst_id,pos_id,updated_at) DO NOTHING");
        let appended = 0, duplicates = 0;
        for (const row of normalized) {
          const result = insert.run(instId, row.posId, row.updatedAt, row.rawJson);
          if (result.changes === 1) appended += 1;
          else {
            const existing = this.#db.prepare("SELECT raw_json FROM okx_demo_positions_history_versions WHERE inst_id=? AND pos_id=? AND updated_at=?").get(instId, row.posId, row.updatedAt);
            if (!existing || existing.raw_json !== row.rawJson) throw new Error("POSITIONS_HISTORY_VERSION_COLLISION");
            duplicates += 1;
          }
        }
        const maxPageTime = normalized.reduce((max, row) => Math.max(max, row.updatedAt), 0);
        const priorHigh = prior ? Number(prior.high_water_u_time) : 0;
        const baseHigh = Number(this.getPositionsHistoryHighWater(instId) ?? 0);
        const highWater = Math.max(priorHigh, baseHigh, maxPageTime);
        if (!highWater) throw new Error("POSITIONS_HISTORY_HIGH_WATER_REQUIRED");
        const highWaterText = String(highWater);
        const pagesCommitted = (prior?.pages_committed ?? 0) + 1;
        const rowsCommitted = (prior?.rows_committed ?? 0) + appended;
        this.#db.prepare("INSERT INTO okx_demo_positions_history_refresh_state (stream_key,high_water_u_time,updated_at,pages_committed,rows_committed) VALUES (?,?,?,?,?) ON CONFLICT(stream_key) DO UPDATE SET high_water_u_time=excluded.high_water_u_time,updated_at=excluded.updated_at,pages_committed=excluded.pages_committed,rows_committed=excluded.rows_committed")
          .run(streamKey, highWaterText, committedAt, pagesCommitted, rowsCommitted);
        this.#db.prepare("INSERT INTO okx_demo_positions_history_refresh_audit (stream_key,high_water_u_time,committed_at,page_rows,pages_committed,rows_committed) VALUES (?,?,?,?,?,?)")
          .run(streamKey, highWaterText, committedAt, normalized.length, pagesCommitted, rowsCommitted);
        this.#db.prepare("INSERT INTO okx_demo_positions_history_refresh_cycles (stream_key,high_water_u_time,updated_at,pages_committed,rows_committed,last_successful_high_water_u_time,target_high_water_u_time,in_progress_after_u_time,cycle_max_u_time,status,cycle_started_at) VALUES (?,?,?,?,?,?,NULL,NULL,?,'COMPLETE',?) ON CONFLICT(stream_key) DO UPDATE SET high_water_u_time=excluded.high_water_u_time,updated_at=excluded.updated_at,pages_committed=excluded.pages_committed,rows_committed=excluded.rows_committed,last_successful_high_water_u_time=excluded.last_successful_high_water_u_time,target_high_water_u_time=NULL,in_progress_after_u_time=NULL,cycle_max_u_time=excluded.cycle_max_u_time,status='COMPLETE',cycle_started_at=excluded.cycle_started_at")
          .run(streamKey, highWaterText, committedAt, pagesCommitted, rowsCommitted, highWaterText, highWaterText, committedAt);
        return Object.freeze({ streamKey, highWaterUTime: highWaterText, pagesCommitted, rowsCommitted, appended, duplicates });
      });
    }

    if (typeof targetHighWaterUTime !== "string" || !/^\d{13}$/.test(targetHighWaterUTime) ||
        typeof reachedTarget !== "boolean" || typeof nextAfterUTime !== "string" ||
        !/^\d{13}$/.test(nextAfterUTime)) {
      throw new Error("INVALID_POSITIONS_HISTORY_REFRESH_PAGE");
    }
    if ((reachedTarget && Number(nextAfterUTime) > Number(targetHighWaterUTime)) ||
        (!reachedTarget && Number(nextAfterUTime) <= Number(targetHighWaterUTime))) {
      throw new Error("POSITIONS_HISTORY_REFRESH_TARGET_REACHED_STATUS_MISMATCH");
    }
    for (const row of normalized) {
      if (Number(row.uTime) < Number(targetHighWaterUTime)) {
        throw new Error("INVALID_POSITIONS_HISTORY_REFRESH_RECORD");
      }
    }
    return this.#transaction(() => {
      const prior = this.#db.prepare("SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(streamKey);
      if (!prior || prior.status !== "RUNNING") throw new Error("POSITIONS_HISTORY_REFRESH_NOT_RUNNING");
      if (prior.target_high_water_u_time !== targetHighWaterUTime) {
        throw new Error("POSITIONS_HISTORY_REFRESH_TARGET_CHANGED");
      }
      if (prior.in_progress_after_u_time && Number(nextAfterUTime) >= Number(prior.in_progress_after_u_time)) {
        throw new Error("POSITIONS_HISTORY_REFRESH_CURSOR_REGRESSION");
      }
      const insert = this.#db.prepare("INSERT INTO okx_demo_positions_history_versions (inst_id,pos_id,updated_at,raw_json) VALUES (?,?,?,?) ON CONFLICT(inst_id,pos_id,updated_at) DO NOTHING");
      let appended = 0, duplicates = 0;
      for (const row of normalized) {
        const result = insert.run(instId, row.posId, row.updatedAt, row.rawJson);
        if (result.changes === 1) appended += 1;
        else {
          const existing = this.#db.prepare("SELECT raw_json FROM okx_demo_positions_history_versions WHERE inst_id=? AND pos_id=? AND updated_at=?").get(instId, row.posId, row.updatedAt);
          if (!existing || existing.raw_json !== row.rawJson) throw new Error("POSITIONS_HISTORY_VERSION_COLLISION");
          duplicates += 1;
        }
      }
      const maxPage = normalized.reduce((max, row) => Math.max(max, row.updatedAt), Number(prior.cycle_max_u_time ?? 0));
      const pages = prior.pages_committed + 1;
      const rows = prior.rows_committed + appended;
      const priorHigh = Number(prior.high_water_u_time ?? 0);
      const baseHigh = Number(this.getPositionsHistoryBaselineHighWater(instId) ?? 0);
      const compatibilityHigh = Math.max(priorHigh, baseHigh, maxPage);
      const completeHigh = Math.max(Number(prior.last_successful_high_water_u_time), maxPage, Number(targetHighWaterUTime));
      this.#db.prepare("UPDATE okx_demo_positions_history_refresh_cycles SET high_water_u_time=?,updated_at=?,pages_committed=?,rows_committed=?,cycle_max_u_time=?,in_progress_after_u_time=?,status=?,last_successful_high_water_u_time=?,target_high_water_u_time=? WHERE stream_key=?")
        .run(String(compatibilityHigh), committedAt, pages, rows, maxPage,
          reachedTarget ? null : nextAfterUTime, reachedTarget ? "COMPLETE" : "RUNNING",
          reachedTarget ? String(completeHigh) : prior.last_successful_high_water_u_time,
          reachedTarget ? null : targetHighWaterUTime, streamKey);
      this.#db.prepare("INSERT INTO okx_demo_positions_history_refresh_audit (stream_key,high_water_u_time,committed_at,page_rows,pages_committed,rows_committed) VALUES (?,?,?,?,?,?)")
        .run(streamKey, String(compatibilityHigh), committedAt, normalized.length, pages, rows);
      return Object.freeze({
        streamKey, highWaterUTime: String(compatibilityHigh), pagesCommitted: pages,
        rowsCommitted: rows, appended, duplicates,
        status: reachedTarget ? "COMPLETE" : "RUNNING",
        nextAfterUTime: reachedTarget ? null : nextAfterUTime,
        lastSuccessfulHighWaterUTime: reachedTarget ? String(completeHigh) : prior.last_successful_high_water_u_time
      });
    });
  }

  markPositionsHistoryRefreshGap({ streamKey, targetHighWaterUTime, committedAt } = {}) {
    if (typeof streamKey !== "string" || !/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/.test(streamKey) ||
        typeof targetHighWaterUTime !== "string" || !/^\d{13}$/.test(targetHighWaterUTime) || !validTime(committedAt)) {
      throw new Error("INVALID_POSITIONS_HISTORY_REFRESH_GAP");
    }
    return this.#transaction(() => {
      const prior = this.#db.prepare(
        "SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?"
      ).get(streamKey);
      if (!prior || prior.status !== "RUNNING" || prior.target_high_water_u_time !== targetHighWaterUTime) {
        throw new Error("POSITIONS_HISTORY_REFRESH_NOT_RUNNING");
      }
      this.#db.prepare(
        "UPDATE okx_demo_positions_history_refresh_cycles SET status='HISTORY_GAP', updated_at=? WHERE stream_key=?"
      ).run(committedAt, streamKey);
      return Object.freeze({
        streamKey, status: "HISTORY_GAP",
        lastSuccessfulHighWaterUTime: prior.last_successful_high_water_u_time
      });
    });
  }

  getPositionsHistoryRefreshState(streamKey) {
    if (typeof streamKey !== "string" || !/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/.test(streamKey)) {
      throw new Error("INVALID_POSITIONS_HISTORY_STREAM_KEY");
    }
    const row = this.#db.prepare(
      "SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?"
    ).get(streamKey);
    if (!row) return null;
    return Object.freeze({
      streamKey: row.stream_key, highWaterUTime: row.high_water_u_time,
      updatedAt: row.updated_at, pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed,
      lastSuccessfulHighWaterUTime: row.last_successful_high_water_u_time,
      targetHighWaterUTime: row.target_high_water_u_time,
      inProgressAfterUTime: row.in_progress_after_u_time, cycleMaxUTime: row.cycle_max_u_time,
      status: row.status, cycleStartedAt: row.cycle_started_at
    });
  }

  getPositionsHistoryRefreshAudit(streamKey) {
    if (typeof streamKey !== "string" || !/^okx_demo_positions_history:(BTC|ETH)-USDT-SWAP$/.test(streamKey)) throw new Error("INVALID_POSITIONS_HISTORY_STREAM_KEY");
    return this.#db.prepare("SELECT * FROM okx_demo_positions_history_refresh_audit WHERE stream_key=? ORDER BY audit_id").all(streamKey).map(row=>({streamKey:row.stream_key,highWaterUTime:row.high_water_u_time,committedAt:row.committed_at,pageRows:row.page_rows,pagesCommitted:row.pages_committed,rowsCommitted:row.rows_committed}));
  }

  getPositionsHistoryHighWater(instId) {
    if (!["BTC-USDT-SWAP","ETH-USDT-SWAP"].includes(instId)) throw new Error("INSTRUMENT_NOT_ALLOWED");
    const row=this.#db.prepare("SELECT MAX(updated_at) AS high FROM (SELECT updated_at FROM okx_demo_positions_history WHERE inst_id=? UNION ALL SELECT updated_at FROM okx_demo_positions_history_versions WHERE inst_id=?)").get(instId,instId);
    return row?.high===null||row?.high===undefined?null:String(row.high);
  }
  getPositionsHistory(instId) {
    if (!["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(instId)) throw new Error("INSTRUMENT_NOT_ALLOWED");
    return this.#db.prepare(`
      WITH all_versions AS (
        SELECT inst_id,pos_id,updated_at,raw_json,0 AS priority FROM okx_demo_positions_history WHERE inst_id=?
        UNION ALL
        SELECT inst_id,pos_id,updated_at,raw_json,1 AS priority FROM okx_demo_positions_history_versions WHERE inst_id=?
      ), ranked AS (
        SELECT raw_json,ROW_NUMBER() OVER (PARTITION BY inst_id,pos_id ORDER BY updated_at DESC,priority DESC) AS rn
        FROM all_versions
      ) SELECT raw_json FROM ranked WHERE rn=1
    `).all(instId,instId).map(row => JSON.parse(row.raw_json));
  }
  getImportCheckpoint(streamKey) {
    if (!validText(streamKey)) throw new Error("INVALID_IMPORT_STREAM_KEY");
    const row = this.#db.prepare("SELECT * FROM strategy_import_checkpoints WHERE stream_key = ?").get(streamKey);
    if (!row) return null;
    return Object.freeze({
      streamKey: row.stream_key, cursorBillId: row.cursor_bill_id,
      baselineHighWaterBillId: this.#db.prepare("SELECT bill_id FROM strategy_import_baseline_high_water WHERE stream_key = ?").get(streamKey)?.bill_id ?? null,
      complete: row.complete === 1, updatedAt: row.updated_at,
      pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed
    });
  }

  backfillImportBaselineHighWater(streamKey,committedAt=Date.now()) {
    if(!validText(streamKey)||!/^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey)||!validTime(committedAt))
      throw new Error("INVALID_IMPORT_BASELINE_BACKFILL");
    return this.#transaction(()=>{
      const checkpoint=this.#db.prepare("SELECT complete FROM strategy_import_checkpoints WHERE stream_key=?").get(streamKey);
      if(!checkpoint||checkpoint.complete!==1) throw new Error("IMPORT_BASELINE_BACKFILL_REQUIRES_COMPLETED_STREAM");
      const existing=this.#db.prepare("SELECT bill_id FROM strategy_import_baseline_high_water WHERE stream_key=?").get(streamKey);
      if(existing) return Object.freeze({streamKey,baselineHighWaterBillId:existing.bill_id,backfilled:false});
      // Replay from the oldest bill reached by the completed legacy scan.
      // Idempotent event keys make this conservative baseline safe.
      const baseline=this.#db.prepare("SELECT cursor_bill_id FROM strategy_import_checkpoints WHERE stream_key=?").get(streamKey)?.cursor_bill_id??"0";
      if(!/^\d{1,24}$/.test(baseline)) throw new Error("IMPORT_BASELINE_BACKFILL_SOURCE_INVALID");
      this.#db.prepare("INSERT INTO strategy_import_baseline_high_water(stream_key,bill_id) VALUES(?,?)").run(streamKey,baseline);
      return Object.freeze({streamKey,baselineHighWaterBillId:baseline,backfilled:true});
    });
  }

  getImportCheckpointAudit(streamKey) {
    if (!validText(streamKey)) throw new Error("INVALID_IMPORT_STREAM_KEY");
    return this.#db.prepare(`
      SELECT stream_key, cursor_bill_id, complete, committed_at, page_rows, pages_committed, rows_committed
      FROM strategy_import_checkpoint_audit WHERE stream_key = ? ORDER BY audit_id
    `).all(streamKey).map(row => ({
      streamKey: row.stream_key, cursorBillId: row.cursor_bill_id, complete: row.complete === 1,
      committedAt: row.committed_at, pageRows: row.page_rows,
      pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed
    }));
  }

  /**
   * Atomically stores raw USDT account bills and advances their independent
   * cursor. These records are intentionally NOT realized-PnL ledger events.
   */
  commitAccountBillsImportPage({ streamKey = "okx_demo_account_bills:USDT",
    records, cursorBillId, complete, committedAt } = {}) {
    if (streamKey !== "okx_demo_account_bills:USDT" || !Array.isArray(records) ||
        !Number.isSafeInteger(committedAt) || committedAt < 0 ||
        typeof complete !== "boolean" ||
        (cursorBillId !== null && (typeof cursorBillId !== "string" || !/^\d{1,24}$/.test(cursorBillId))) ||
        (records.length > 0 && cursorBillId === null) ||
        (!complete && cursorBillId === null)) {
      throw new Error("INVALID_ACCOUNT_BILLS_CHECKPOINT");
    }
    const normalized = records.map(row => {
      if (!row || row.ccy !== "USDT" ||
          typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
          typeof row.ts !== "string" || !/^\d{13}$/.test(row.ts) ||
          typeof row.type !== "string" || !/^\d+$/.test(row.type) ||
          typeof row.subType !== "string" || !/^\d+$/.test(row.subType) ||
          typeof row.balChg !== "string" || !row.balChg.trim() ||
          !Number.isFinite(Number(row.balChg))) {
        throw new Error("INVALID_ACCOUNT_BILL_RECORD");
      }
      const rawJson = JSON.stringify(row);
      if (typeof rawJson !== "string" || Buffer.byteLength(rawJson) > 16384) {
        throw new Error("INVALID_ACCOUNT_BILL_RECORD_SIZE");
      }
      return {
        billId: row.billId, occurredAt: Number(row.ts), billType: row.type,
        billSubType: row.subType, balanceChangeUsdt: Number(row.balChg), rawJson
      };
    });
    const pageIds = new Set();
    let priorId;
    for (const row of normalized) {
      const id = BigInt(row.billId);
      if (pageIds.has(row.billId)) throw new Error("ACCOUNT_BILLS_PAGE_DUPLICATE_ID");
      if (priorId !== undefined && id >= priorId) throw new Error("ACCOUNT_BILLS_PAGE_ORDER_INVALID");
      pageIds.add(row.billId);
      priorId = id;
    }
    if (normalized.length > 0 && normalized.at(-1).billId !== cursorBillId) {
      throw new Error("ACCOUNT_BILLS_CURSOR_MUST_MATCH_OLDEST_ROW");
    }

    return this.#transaction(() => {
      const prior = this.#db.prepare(
        "SELECT * FROM okx_demo_account_bills_checkpoints WHERE stream_key = ?"
      ).get(streamKey);
      if (prior?.complete) throw new Error("ACCOUNT_BILLS_STREAM_ALREADY_COMPLETE");
      if (prior?.cursor_bill_id && cursorBillId !== prior.cursor_bill_id &&
          cursorBillId !== null && BigInt(cursorBillId) >= BigInt(prior.cursor_bill_id)) {
        throw new Error("ACCOUNT_BILLS_CURSOR_NOT_ADVANCING");
      }
      if (prior?.cursor_bill_id && cursorBillId === null) {
        throw new Error("ACCOUNT_BILLS_CURSOR_REQUIRED");
      }
      if (prior?.cursor_bill_id && cursorBillId === prior.cursor_bill_id &&
          !(complete && normalized.length === 0)) {
        throw new Error("ACCOUNT_BILLS_CURSOR_NOT_ADVANCING");
      }
      const insert = this.#db.prepare(
        "INSERT INTO okx_demo_account_bills (bill_id, occurred_at, bill_type, bill_sub_type, balance_change_usdt, raw_json) VALUES (?, ?, ?, ?, ?, ?)"
      );
      for (const row of normalized) {
        try {
          insert.run(row.billId, row.occurredAt, row.billType, row.billSubType,
            row.balanceChangeUsdt, row.rawJson);
        } catch (error) {
          if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
            throw new Error("ACCOUNT_BILL_ALREADY_IMPORTED");
          }
          throw error;
        }
      }
      const pagesCommitted = (prior?.pages_committed ?? 0) + 1;
      const rowsCommitted = (prior?.rows_committed ?? 0) + normalized.length;
      this.#db.prepare(
        "INSERT INTO okx_demo_account_bills_checkpoints (stream_key, cursor_bill_id, complete, updated_at, pages_committed, rows_committed) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(stream_key) DO UPDATE SET cursor_bill_id=excluded.cursor_bill_id, complete=excluded.complete, updated_at=excluded.updated_at, pages_committed=excluded.pages_committed, rows_committed=excluded.rows_committed"
      ).run(streamKey, cursorBillId ?? prior?.cursor_bill_id ?? null,
        complete ? 1 : 0, committedAt, pagesCommitted, rowsCommitted);
      this.#db.prepare(
        "INSERT INTO okx_demo_account_bills_checkpoint_audit (stream_key, cursor_bill_id, complete, committed_at, page_rows, pages_committed, rows_committed) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(streamKey, cursorBillId ?? prior?.cursor_bill_id ?? null,
        complete ? 1 : 0, committedAt, normalized.length, pagesCommitted, rowsCommitted);
      return Object.freeze({
        streamKey, pagesCommitted, rowsCommitted, appended: normalized.length,
        complete, cursorBillId: cursorBillId ?? prior?.cursor_bill_id ?? null
      });
    });
  }

  getAccountBillsCheckpoint(streamKey = "okx_demo_account_bills:USDT") {
    if (streamKey !== "okx_demo_account_bills:USDT") throw new Error("INVALID_ACCOUNT_BILLS_STREAM_KEY");
    const row = this.#db.prepare(
      "SELECT * FROM okx_demo_account_bills_checkpoints WHERE stream_key = ?"
    ).get(streamKey);
    if (!row) return null;
    return Object.freeze({
      streamKey: row.stream_key, cursorBillId: row.cursor_bill_id,
      complete: row.complete === 1, updatedAt: row.updated_at,
      pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed
    });
  }

  getAccountBillsCheckpointAudit(streamKey = "okx_demo_account_bills:USDT") {
    if (streamKey !== "okx_demo_account_bills:USDT") throw new Error("INVALID_ACCOUNT_BILLS_STREAM_KEY");
    return this.#db.prepare(
      "SELECT stream_key, cursor_bill_id, complete, committed_at, page_rows, pages_committed, rows_committed FROM okx_demo_account_bills_checkpoint_audit WHERE stream_key = ? ORDER BY audit_id"
    ).all(streamKey).map(row => ({
      streamKey: row.stream_key, cursorBillId: row.cursor_bill_id,
      complete: row.complete === 1, committedAt: row.committed_at,
      pageRows: row.page_rows, pagesCommitted: row.pages_committed,
      rowsCommitted: row.rows_committed
    }));
  }

  getAccountBills({ from, to, billType, billSubType } = {}) {
    for (const value of [from, to]) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
        throw new Error("INVALID_ACCOUNT_BILLS_TIME_RANGE");
      }
    }
    if (from !== undefined && to !== undefined && from > to) {
      throw new Error("INVALID_ACCOUNT_BILLS_TIME_RANGE");
    }
    for (const value of [billType, billSubType]) {
      if (value !== undefined && (typeof value !== "string" || !/^\d+$/.test(value))) {
        throw new Error("INVALID_ACCOUNT_BILLS_TYPE_FILTER");
      }
    }
    const clauses = [];
    const params = [];
    if (from !== undefined) { clauses.push("occurred_at >= ?"); params.push(from); }
    if (to !== undefined) { clauses.push("occurred_at <= ?"); params.push(to); }
    if (billType !== undefined) { clauses.push("bill_type = ?"); params.push(billType); }
    if (billSubType !== undefined) { clauses.push("bill_sub_type = ?"); params.push(billSubType); }
    const sql = "SELECT * FROM okx_demo_account_bills" +
      (clauses.length ? " WHERE " + clauses.join(" AND ") : "") +
      " ORDER BY occurred_at, bill_id";
    return this.#db.prepare(sql).all(...params).map(row => ({
      billId: row.bill_id, occurredAt: row.occurred_at,
      type: row.bill_type, subType: row.bill_sub_type,
      balChg: row.balance_change_usdt, currency: "USDT",
      raw: JSON.parse(row.raw_json)
    }));
  }

  appendCashBalanceSnapshot({ snapshotId, occurredAt, cashBalanceUsdt, source = "OKX_DEMO_PRIVATE_REST", sourceRef, details } = {}) {
    if (!validText(snapshotId) || snapshotId.length > 128 || !validTime(occurredAt) || occurredAt <= 0 ||
        !validFinite(cashBalanceUsdt) || cashBalanceUsdt < 0 || source !== "OKX_DEMO_PRIVATE_REST" ||
        !validText(sourceRef)) throw new Error("INVALID_CASH_BALANCE_SNAPSHOT");
    const detailsJson = safeDetails(details);
    return this.#transaction(() => {
      const prior = this.#db.prepare("SELECT * FROM okx_demo_cash_balance_snapshots WHERE snapshot_id = ?").get(snapshotId);
      if (prior) {
        if (prior.occurred_at !== occurredAt || prior.cash_balance_usdt !== cashBalanceUsdt ||
            prior.source !== source || prior.source_ref !== sourceRef || prior.details_json !== detailsJson) {
          throw new Error("CASH_BALANCE_SNAPSHOT_ID_COLLISION");
        }
        return Object.freeze({ appended: false, duplicate: true, snapshotId });
      }
      this.#db.prepare(`INSERT INTO okx_demo_cash_balance_snapshots
        (snapshot_id, occurred_at, cash_balance_usdt, source, source_ref, details_json)
        VALUES (?, ?, ?, ?, ?, ?)`).run(snapshotId, occurredAt, cashBalanceUsdt, source, sourceRef, detailsJson);
      return Object.freeze({ appended: true, duplicate: false, snapshotId });
    });
  }

  getCashBalanceSnapshots({ from, to, limit = 1000 } = {}) {
    for (const value of [from, to]) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new Error("INVALID_CASH_BALANCE_SNAPSHOT_RANGE");
    }
    if (from !== undefined && to !== undefined && from > to) throw new Error("INVALID_CASH_BALANCE_SNAPSHOT_RANGE");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw new Error("INVALID_CASH_BALANCE_SNAPSHOT_LIMIT");
    const clauses = [], params = [];
    if (from !== undefined) { clauses.push("occurred_at >= ?"); params.push(from); }
    if (to !== undefined) { clauses.push("occurred_at <= ?"); params.push(to); }
    params.push(limit);
    return this.#db.prepare(`SELECT * FROM okx_demo_cash_balance_snapshots${clauses.length ? " WHERE " + clauses.join(" AND ") : ""}
      ORDER BY occurred_at, snapshot_id LIMIT ?`).all(...params).map(row => ({
        snapshotId: row.snapshot_id, occurredAt: row.occurred_at,
        cashBalanceUsdt: row.cash_balance_usdt, source: row.source,
        sourceRef: row.source_ref, details: JSON.parse(row.details_json)
      }));
  }

  appendEquitySnapshot({ eventId, occurredAt, equityUsdt, source, sourceRef, details } = {}) {
    if (!validText(eventId) || !validTime(occurredAt) || !validFinite(equityUsdt) || equityUsdt <= 0 ||
        !validText(source) || !validText(sourceRef)) throw new Error("INVALID_EQUITY_SNAPSHOT");
    return this.#append({
      eventId, eventType: "equity_snapshot", occurredAt, pnlUsdt: null, equityUsdt,
      source, sourceRef, detailsJson: safeDetails(details)
    });
  }

  getRiskMetrics({ now, dayStart, weekStart, initialEquityUsdt, maxSnapshotAgeMs = 30000 } = {}) {
    if (!validTime(now) || !validTime(dayStart) || !validTime(weekStart) ||
        dayStart > now || weekStart > dayStart || !validFinite(initialEquityUsdt) ||
        initialEquityUsdt <= 0 || !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 0) {
      throw new Error("INVALID_RISK_METRICS_WINDOW");
    }
    const latest = this.#db.prepare(`
      SELECT occurred_at, equity_usdt FROM strategy_ledger_events
      WHERE event_type = 'equity_snapshot'
      ORDER BY occurred_at DESC, event_id DESC LIMIT 1
    `).get();
    if (!latest) throw new Error("EQUITY_SNAPSHOT_REQUIRED");
    if (latest.occurred_at > now || now - latest.occurred_at > maxSnapshotAgeMs) {
      throw new Error("EQUITY_SNAPSHOT_STALE");
    }

    const loss = this.#db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN occurred_at >= ? AND occurred_at <= ? AND pnl_usdt < 0 THEN -pnl_usdt ELSE 0 END), 0) AS daily_loss,
        COALESCE(SUM(CASE WHEN occurred_at >= ? AND occurred_at <= ? AND pnl_usdt < 0 THEN -pnl_usdt ELSE 0 END), 0) AS weekly_loss
      FROM strategy_ledger_events WHERE event_type = 'realized_pnl'
    `).get(dayStart, now, weekStart, now);

    const snapshots = this.#db.prepare(`
      SELECT occurred_at, equity_usdt FROM strategy_ledger_events
      WHERE event_type = 'equity_snapshot' AND occurred_at <= ?
      ORDER BY occurred_at, event_id
    `).all(now);
    let peak = initialEquityUsdt;
    let maxDrawdown = 0;
    for (const row of snapshots) {
      peak = Math.max(peak, row.equity_usdt);
      maxDrawdown = Math.max(maxDrawdown, peak - row.equity_usdt);
    }
    const currentDrawdown = Math.max(0, peak - latest.equity_usdt);
    return Object.freeze({
      dailyRealizedLossUsdt: loss.daily_loss,
      weeklyRealizedLossUsdt: loss.weekly_loss,
      strategyDrawdownUsdt: maxDrawdown,
      currentDrawdownUsdt: currentDrawdown,
      currentEquityUsdt: latest.equity_usdt,
      equitySnapshotAt: latest.occurred_at,
      source: "SQLITE_STRATEGY_LEDGER",
      readOnly: true
    });
  }

  getEvents({ eventType } = {}) {
    if (eventType !== undefined && !["realized_pnl", "equity_snapshot"].includes(eventType)) {
      throw new Error("INVALID_LEDGER_EVENT_TYPE");
    }
    const rows = eventType
      ? this.#db.prepare("SELECT * FROM strategy_ledger_events WHERE event_type = ? ORDER BY occurred_at, event_id").all(eventType)
      : this.#db.prepare("SELECT * FROM strategy_ledger_events ORDER BY occurred_at, event_id").all();
    return rows.map(row => ({
      eventId: row.event_id, eventType: row.event_type, occurredAt: row.occurred_at,
      pnlUsdt: row.pnl_usdt, equityUsdt: row.equity_usdt, source: row.source,
      sourceRef: row.source_ref, details: JSON.parse(row.details_json)
    }));
  }

  getIncrementalBaselineHighWaterBillId(streamKey) {
    if (streamKey === "okx_demo_account_bills:USDT") {
      const rows = this.#db.prepare("SELECT bill_id FROM okx_demo_account_bills").all();
      if (!rows.length) return null;
      return rows.map(row => row.bill_id).sort((a,b) => BigInt(a) > BigInt(b) ? -1 : BigInt(a) < BigInt(b) ? 1 : 0)[0];
    }
    const valid = typeof streamKey === "string" && /^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey);
    if (!valid) throw new Error("INVALID_INCREMENTAL_STREAM_KEY");
    const checkpoint = this.getImportCheckpoint(streamKey);
    if (!checkpoint?.complete) throw new Error("INCREMENTAL_BASELINE_INCOMPLETE");
    // Never infer the funding high-water from normalized PnL events: subtype filtering
    // deliberately excludes other bills. Legacy checkpoints without this metadata fail closed.
    return checkpoint.baselineHighWaterBillId ?? null;
  }

  beginIncrementalRefresh(streamKey, committedAt) {
    if (!Number.isSafeInteger(committedAt) || committedAt < 0) throw new Error("INVALID_INCREMENTAL_REFRESH_TIME");
    const valid = streamKey === "okx_demo_account_bills:USDT" ||
      (typeof streamKey === "string" && /^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey));
    if (!valid) throw new Error("INVALID_INCREMENTAL_STREAM_KEY");
    return this.#transaction(() => {
      const prior = this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_state WHERE stream_key=?").get(streamKey);
      if (prior?.status === "HISTORY_GAP") throw new Error("INCREMENTAL_HISTORY_GAP_REQUIRES_OPERATOR_RECOVERY");
      if (prior?.status === "RUNNING") {
         const ageMs = committedAt - prior.cycle_started_at;
         if (ageMs < 0) throw new Error("INCREMENTAL_REFRESH_CLOCK_REGRESSION");
         if (ageMs > MAX_INCREMENTAL_REFRESH_AGE_MS) {
           throw new Error("INCREMENTAL_REFRESH_STALE_REQUIRES_OPERATOR_RECOVERY");
         }
         return this.getIncrementalRefreshState(streamKey);
       }
      let baseline;
      if (prior) baseline = prior.last_successful_high_water_bill_id;
      else {
        const checkpoint = streamKey === "okx_demo_account_bills:USDT"
          ? this.getAccountBillsCheckpoint(streamKey) : this.getImportCheckpoint(streamKey);
        if (!checkpoint?.complete) throw new Error("INCREMENTAL_BASELINE_INCOMPLETE");
        baseline = this.getIncrementalBaselineHighWaterBillId(streamKey);
      }
      if (typeof baseline !== "string" || !/^\d{1,24}$/.test(baseline)) {
        throw new Error("INCREMENTAL_BASELINE_HIGH_WATER_MISSING");
      }
      this.#db.prepare(`
        INSERT INTO okx_demo_incremental_refresh_state
          (stream_key,last_successful_high_water_bill_id,target_high_water_bill_id,in_progress_after_bill_id,
           cycle_max_bill_id,status,cycle_started_at,updated_at,pages_committed,rows_committed)
        VALUES (?,?,?,NULL,NULL,'RUNNING',?,?,0,0)
        ON CONFLICT(stream_key) DO UPDATE SET target_high_water_bill_id=excluded.target_high_water_bill_id,
          in_progress_after_bill_id=NULL,cycle_max_bill_id=NULL,status='RUNNING',
          cycle_started_at=excluded.cycle_started_at,updated_at=excluded.updated_at,
          pages_committed=0,rows_committed=0
      `).run(streamKey, prior?.last_successful_high_water_bill_id ?? baseline, baseline, committedAt, committedAt);
      return this.getIncrementalRefreshState(streamKey);
    });
  }

  getIncrementalRefreshState(streamKey) {
    const row = this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_state WHERE stream_key=?").get(streamKey);
    if (!row) return null;
    return Object.freeze({streamKey:row.stream_key,lastSuccessfulHighWaterBillId:row.last_successful_high_water_bill_id,
      targetHighWaterBillId:row.target_high_water_bill_id,inProgressAfterBillId:row.in_progress_after_bill_id,
      cycleMaxBillId:row.cycle_max_bill_id,status:row.status,cycleStartedAt:row.cycle_started_at,
      updatedAt:row.updated_at,pagesCommitted:row.pages_committed,rowsCommitted:row.rows_committed});
  }

  getIncrementalRefreshStates() {
    return this.#db.prepare("SELECT stream_key FROM okx_demo_incremental_refresh_state ORDER BY stream_key").all()
      .map(row => this.getIncrementalRefreshState(row.stream_key));
  }

  commitIncrementalPnlRefreshPage({streamKey,records,events,cursorBillId,status,committedAt,historyExhausted=false,pageLimit=100}={}) {
    if (typeof streamKey!=="string" || !/^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey) ||
        !Array.isArray(records) || !Array.isArray(events) || !["RUNNING","COMPLETE","HISTORY_GAP"].includes(status) ||
        !Number.isSafeInteger(committedAt) || committedAt<0 || !Number.isSafeInteger(pageLimit) ||
        pageLimit<1 || pageLimit>100 || records.length>pageLimit || typeof historyExhausted!=="boolean" ||
        (historyExhausted && records.length>=pageLimit)) throw new Error("INVALID_INCREMENTAL_PNL_PAGE");
    return this.#commitIncrementalPage({streamKey,records,cursorBillId,status,committedAt,events,historyExhausted,pageLimit});
  }

  commitIncrementalAccountBillsPage({streamKey="okx_demo_account_bills:USDT",records,cursorBillId,status,committedAt}={}) {
    if (streamKey!=="okx_demo_account_bills:USDT" || !Array.isArray(records) ||
        !["RUNNING","COMPLETE","HISTORY_GAP"].includes(status) || !Number.isSafeInteger(committedAt) || committedAt<0)
      throw new Error("INVALID_INCREMENTAL_ACCOUNT_BILLS_PAGE");
    return this.#commitIncrementalPage({streamKey,records,cursorBillId,status,committedAt,events:[],historyExhausted:false,pageLimit:100});
  }

  #commitIncrementalPage({streamKey,records,cursorBillId,status,committedAt,events,historyExhausted=false,pageLimit=100}) {
    const state=this.getIncrementalRefreshState(streamKey);
    if (!state || state.status!=="RUNNING" || !state.targetHighWaterBillId) throw new Error("INCREMENTAL_REFRESH_NOT_RUNNING");
    const ids=records.map(row=>row?.billId);
    let priorId;
    const seen=new Set();
    for(const id of ids){
      if(typeof id!=="string" || !/^\d{1,24}$/.test(id) || seen.has(id)) throw new Error("INCREMENTAL_PAGE_INVALID_BILL_ID");
      const n=BigInt(id);
      if(priorId!==undefined && n>=priorId) throw new Error("INCREMENTAL_PAGE_ORDER_INVALID");
      if(state.inProgressAfterBillId!==null && state.inProgressAfterBillId!==undefined && n>=BigInt(state.inProgressAfterBillId))
        throw new Error("INCREMENTAL_CURSOR_NOT_ADVANCING");
      seen.add(id); priorId=n;
    }
    const oldest=ids.at(-1)??state.inProgressAfterBillId??null;
    if(ids.length && cursorBillId!==oldest) throw new Error("INCREMENTAL_CURSOR_MUST_MATCH_OLDEST_ROW");
    if(streamKey==="okx_demo_account_bills:USDT"){
      for(const row of records){
        if(!row || row.ccy!=="USDT" || typeof row.ts!=="string" || !/^\d{13}$/.test(row.ts) ||
           typeof row.type!=="string" || !/^\d+$/.test(row.type) || typeof row.subType!=="string" || !/^\d+$/.test(row.subType) ||
           typeof row.balChg!=="string" || !row.balChg.trim() || !Number.isFinite(Number(row.balChg)))
          throw new Error("INVALID_INCREMENTAL_ACCOUNT_BILL");
      }
      if(events.length) throw new Error("ACCOUNT_BILLS_CANNOT_CREATE_PNL_EVENTS");
    } else {
      const match=streamKey.match(/^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/);
      const expectedSource="okx_demo_"+match[1];
      const expectedInstrument=match[2]+"-USDT-SWAP";
      const pageIds=new Set(ids);
      for(const row of records){
        if(!row || row.instType!=="SWAP" || row.instId!==expectedInstrument)
          throw new Error("INCREMENTAL_PNL_RECORD_STREAM_MISMATCH");
        if(match[1]==="funding" && (row.type!=="8" || row.ccy!=="USDT"))
          throw new Error("INCREMENTAL_FUNDING_RECORD_INVALID");
      }
      const expectedEventIds=new Set(records
        .filter(row=>match[1]!=="funding" || ["173","174"].includes(row.subType))
        .map(row=>row.billId));
      const actualEventIds=new Set();
      for(const event of events){
        const eventBillId=typeof event?.sourceRef==="string" && event.sourceRef.startsWith(expectedInstrument+":")
          ?event.sourceRef.slice(expectedInstrument.length+1):"";
        if(event?.source!==expectedSource || event.details?.instrumentId!==expectedInstrument ||
           !pageIds.has(eventBillId) || event.eventId!==expectedSource+":"+expectedInstrument+":"+eventBillId ||
           (match[1]==="funding" && !["173","174"].includes(event.details?.subtype)) ||
           actualEventIds.has(eventBillId))
          throw new Error("INCREMENTAL_PNL_EVENT_STREAM_MISMATCH");
        actualEventIds.add(eventBillId);
      }
      if(actualEventIds.size!==expectedEventIds.size ||
         [...expectedEventIds].some(id=>!actualEventIds.has(id)))
        throw new Error("INCREMENTAL_PNL_EVENT_SET_INCOMPLETE");
    }
    if(!ids.length && status==="RUNNING") throw new Error("INCREMENTAL_EMPTY_PAGE_CANNOT_RUN");
    const reached=ids.includes(state.targetHighWaterBillId) ||
      (state.targetHighWaterBillId==="0" && historyExhausted && records.length<pageLimit);
    if(historyExhausted && state.targetHighWaterBillId!=="0") throw new Error("INCREMENTAL_HISTORY_EXHAUSTED_WITH_NONEMPTY_BASELINE");
    if(status==="COMPLETE"&&!reached) throw new Error("INCREMENTAL_TARGET_NOT_REACHED");
    if(status==="RUNNING"&&reached) throw new Error("INCREMENTAL_TARGET_REACHED_STATUS_MISMATCH");
    return this.#transaction(()=>{
      const current=this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_state WHERE stream_key=?").get(streamKey);
      if(!current || current.status!=="RUNNING" || current.target_high_water_bill_id!==state.targetHighWaterBillId ||
         current.in_progress_after_bill_id!==state.inProgressAfterBillId) throw new Error("INCREMENTAL_REFRESH_STATE_CHANGED");
      if(streamKey==="okx_demo_account_bills:USDT"){
        const insert=this.#db.prepare("INSERT INTO okx_demo_account_bills (bill_id,occurred_at,bill_type,bill_sub_type,balance_change_usdt,raw_json) VALUES (?,?,?,?,?,?)");
        for(const row of records){
          if(!row || row.ccy!=="USDT" || typeof row.ts!=="string" || !/^\d{13}$/.test(row.ts) ||
             typeof row.type!=="string" || !/^\d+$/.test(row.type) || typeof row.subType!=="string" || !/^\d+$/.test(row.subType) ||
             typeof row.balChg!=="string" || !row.balChg.trim() || !Number.isFinite(Number(row.balChg))) throw new Error("INVALID_INCREMENTAL_ACCOUNT_BILL");
          const rawJson=JSON.stringify(row);
          if(row.billId===state.targetHighWaterBillId){
            const existing=this.#db.prepare("SELECT raw_json FROM okx_demo_account_bills WHERE bill_id=?").get(row.billId);
            if(!existing) throw new Error("INCREMENTAL_TARGET_BILL_MISSING_FROM_BASELINE");
            const priorRow=JSON.parse(existing.raw_json);
            const canonical=value=>JSON.stringify(Object.keys(value).sort().map(key=>[key,value[key]]));
            if(canonical(priorRow)!==canonical(row)) throw new Error("INCREMENTAL_TARGET_BILL_PAYLOAD_MISMATCH");
            continue;
          }
          insert.run(row.billId,Number(row.ts),row.type,row.subType,Number(row.balChg),rawJson);
        }
      } else {
        const normalized=events.map(event=>{
          if(!event || !validText(event.eventId)||!validText(event.source)||!validText(event.sourceRef)||
             !validTime(event.occurredAt)||!validFinite(event.pnlUsdt)) throw new Error("INVALID_INCREMENTAL_PNL_EVENT");
          return {eventId:event.eventId,eventType:"realized_pnl",occurredAt:event.occurredAt,pnlUsdt:event.pnlUsdt,
            equityUsdt:null,source:event.source,sourceRef:event.sourceRef,detailsJson:safeDetails(event.details)};
        });
        const eventRefs=new Set();
        for(const event of normalized){const k=event.source+"\\u0000"+event.sourceRef;if(eventRefs.has(k))throw new Error("INCREMENTAL_DUPLICATE_EVENT");eventRefs.add(k);}
        normalized.forEach(event=>this.#appendRecord(event));
      }
      const pages=current.pages_committed+1, rows=current.rows_committed+records.length;
      const cycleMax=current.cycle_max_bill_id ?? ids[0] ?? state.targetHighWaterBillId;
      const lastSuccessful=status==="COMPLETE" ? cycleMax : current.last_successful_high_water_bill_id;
      const freshnessAt=status==="COMPLETE"?current.cycle_started_at:committedAt;
      this.#db.prepare(`
        UPDATE okx_demo_incremental_refresh_state SET
          last_successful_high_water_bill_id=?,in_progress_after_bill_id=?,cycle_max_bill_id=?,
          status=?,updated_at=?,pages_committed=?,rows_committed=? WHERE stream_key=?
      `).run(lastSuccessful, status==="COMPLETE"?null:oldest, cycleMax,status,freshnessAt,pages,rows,streamKey);
      this.#db.prepare(`
        INSERT INTO okx_demo_incremental_refresh_audit
          (stream_key,cursor_bill_id,target_high_water_bill_id,status,committed_at,page_rows,pages_committed,rows_committed)
        VALUES (?,?,?,?,?,?,?,?)
      `).run(streamKey,oldest,state.targetHighWaterBillId,status,committedAt,records.length,pages,rows);
      return this.getIncrementalRefreshState(streamKey);
    });
  }

  createHistoryRecoveryApprovalTicket({authority,ticketId,payloadFingerprint,expectedState,approvalIdempotencyKey,createdAt,expiresAt}={}) {
    this.#assertRecoveryAuthority(authority);
    if (!validText(ticketId) || ticketId.length<16 || ticketId.length>128 ||
        typeof payloadFingerprint!=="string" || !/^[a-f0-9]{64}$/.test(payloadFingerprint) ||
        !validText(approvalIdempotencyKey) || approvalIdempotencyKey.length<16 || approvalIdempotencyKey.length>128 ||
        !expectedState || expectedState.status!=="HISTORY_GAP" ||
        !Number.isSafeInteger(createdAt) || createdAt<0 ||
        !Number.isSafeInteger(expiresAt) || expiresAt<=createdAt) {
      throw new Error("INVALID_HISTORY_RECOVERY_TICKET");
    }
    const keys=["streamKey","lastSuccessfulHighWaterBillId","targetHighWaterBillId",
      "inProgressAfterBillId","cycleMaxBillId","status","cycleStartedAt","updatedAt","pagesCommitted","rowsCommitted"];
    const state={};
    for(const key of keys) state[key]=expectedState[key] ?? null;
    if (!validText(state.streamKey) || state.status!=="HISTORY_GAP" ||
        !/^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(state.streamKey) &&
        state.streamKey!=="okx_demo_account_bills:USDT" ||
        !/^\d{1,24}$/.test(state.lastSuccessfulHighWaterBillId ?? "") ||
        !/^\d{1,24}$/.test(state.cycleMaxBillId ?? "") ||
        !/^\d{1,24}$/.test(state.inProgressAfterBillId ?? "") ||
        ![state.cycleStartedAt,state.updatedAt,state.pagesCommitted,state.rowsCommitted].every(v=>Number.isSafeInteger(v)&&v>=0)) {
      throw new Error("INVALID_HISTORY_RECOVERY_STATE");
    }
    const expectedStateJson=JSON.stringify(state);
    return this.#transaction(()=>{
      const prior=this.#db.prepare("SELECT * FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get(ticketId);
      if(prior) {
        if(prior.payload_fingerprint!==payloadFingerprint || prior.expected_state_json!==expectedStateJson ||
           prior.issued_approval_idempotency_key!==approvalIdempotencyKey ||
           prior.created_at!==createdAt || prior.expires_at!==expiresAt) throw new Error("RECOVERY_TICKET_ID_COLLISION");
        return Object.freeze({ticketId,duplicate:true});
      }
      const current=this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_state WHERE stream_key=?").get(state.streamKey);
      if(!matchesLiveHistoryGap(current,state)) throw new Error("RECOVERY_GAP_STATE_CHANGED");
      this.#db.prepare("INSERT INTO demo_history_recovery_approval_tickets (ticket_id,payload_fingerprint,expected_state_json,issued_approval_idempotency_key,created_at,expires_at) VALUES (?,?,?,?,?,?)")
        .run(ticketId,payloadFingerprint,expectedStateJson,approvalIdempotencyKey,createdAt,expiresAt);
      this.#db.prepare("INSERT INTO demo_history_recovery_approval_audit (event_id,ticket_id,event_type,occurred_at,actor,payload_fingerprint,idempotency_key,details_json) VALUES (?,?, 'created', ?,NULL,?,?, '{}')")
        .run("created:"+ticketId,ticketId,createdAt,payloadFingerprint,"issued:"+approvalIdempotencyKey);
      return Object.freeze({ticketId,duplicate:false});
    });
  }

  approveHistoryRecoveryTicket({authority,ticketId,payloadFingerprint,principal,confirmationPhrase,approvalIdempotencyKey,approvedAt}={}) {
    this.#assertRecoveryAuthority(authority);
    const subject=principal?.subject;
    if(!validText(ticketId)||typeof payloadFingerprint!=="string"||!/^[a-f0-9]{64}$/.test(payloadFingerprint)||
       !validText(subject)||!Array.isArray(principal?.roles)||!principal.roles.includes("reviewer")||
       confirmationPhrase!=="RECOVER DEMO HISTORY GAP"||!validText(approvalIdempotencyKey)||
       approvalIdempotencyKey.length>128||!Number.isSafeInteger(approvedAt)||approvedAt<0) {
      throw new Error("RECOVERY_REVIEWER_APPROVAL_REQUIRED");
    }
    return this.#transaction(()=>{
      const transactionNow=this.#clock();
      if (!Number.isSafeInteger(transactionNow) || transactionNow < 0) throw new Error("INVALID_LEDGER_CLOCK");
      const ticket=this.#db.prepare("SELECT * FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get(ticketId);
      if(!ticket||ticket.payload_fingerprint!==payloadFingerprint) throw new Error("RECOVERY_TICKET_NOT_FOUND");
       if(ticket.issued_approval_idempotency_key!==approvalIdempotencyKey) throw new Error("RECOVERY_APPROVAL_KEY_MISMATCH");
      if(approvedAt<ticket.created_at||approvedAt>=ticket.expires_at||approvedAt>transactionNow||
         transactionNow<ticket.created_at||transactionNow>=ticket.expires_at) throw new Error("RECOVERY_TICKET_EXPIRED");
      if(ticket.consumed_at!==null) throw new Error("RECOVERY_TICKET_ALREADY_CONSUMED");
      if(ticket.approved_at!==null) {
        if(ticket.approved_by===subject&&ticket.approval_idempotency_key===approvalIdempotencyKey)
          return Object.freeze({ticketId,approved:true,duplicate:true});
        throw new Error("RECOVERY_TICKET_ALREADY_APPROVED");
      }
      const expectedState=JSON.parse(ticket.expected_state_json);
      const current=this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_state WHERE stream_key=?").get(expectedState.streamKey);
      if(!matchesLiveHistoryGap(current,expectedState)) throw new Error("RECOVERY_GAP_STATE_CHANGED");
      this.#db.prepare("UPDATE demo_history_recovery_approval_tickets SET approved_at=?,approved_by=?,approval_idempotency_key=? WHERE ticket_id=?")
        .run(approvedAt,subject,approvalIdempotencyKey,ticketId);
      this.#db.prepare("INSERT INTO demo_history_recovery_approval_audit (event_id,ticket_id,event_type,occurred_at,actor,payload_fingerprint,idempotency_key,details_json) VALUES (?,?, 'approved', ?,?,?,?,'{}')")
        .run("approved:"+ticketId,ticketId,approvedAt,subject,payloadFingerprint,"approved:"+approvalIdempotencyKey);
      return Object.freeze({ticketId,approved:true,duplicate:false});
    });
  }

  commitApprovedHistoryRecovery({authority,ticketId,payloadFingerprint,approvalIdempotencyKey,principal,
    expectedState,records,events=[],accountScope,evidenceSha256,attestationId,fromBillIdExclusive,
    toBillIdInclusive,committedAt}={}) {
    this.#assertRecoveryAuthority(authority);
    const subject=principal?.subject;
    if(!validText(ticketId)||typeof payloadFingerprint!=="string"||!/^[a-f0-9]{64}$/.test(payloadFingerprint)||
       !validText(approvalIdempotencyKey)||!validText(subject)||!Array.isArray(principal?.roles)||
       !principal.roles.includes("reviewer")||!Array.isArray(records)||!Array.isArray(events)||
       !validText(accountScope)||typeof evidenceSha256!=="string"||!/^[a-f0-9]{64}$/.test(evidenceSha256)||
       !validText(attestationId)||!/^\d{1,24}$/.test(fromBillIdExclusive??"")||
       !/^\d{1,24}$/.test(toBillIdInclusive??"")||!Number.isSafeInteger(committedAt)||committedAt<0) {
      throw new Error("INVALID_HISTORY_RECOVERY_COMMIT");
    }
    return this.#transaction(()=>{
      const transactionNow=this.#clock();
      if (!Number.isSafeInteger(transactionNow) || transactionNow < 0) throw new Error("INVALID_LEDGER_CLOCK");
      const prior=this.#db.prepare("SELECT * FROM demo_history_recovery_attestations WHERE idempotency_key=?").get(approvalIdempotencyKey);
      if(prior) {
        if(prior.ticket_id!==ticketId||prior.payload_fingerprint!==payloadFingerprint||prior.reviewer_subject!==subject)
          throw new Error("RECOVERY_IDEMPOTENCY_COLLISION");
        if(prior.recovered_rows===null) throw new Error("RECOVERY_REPLAY_LEGACY_COUNTS_UNAVAILABLE");
        return Object.freeze({
          attestationId:prior.attestation_id,duplicate:true,status:"COMPLETE",
          streamKey:prior.stream_key,recoveredRows:prior.recovered_rows,evidenceRows:prior.row_count,
          reviewerSubject:prior.reviewer_subject,committedAt:prior.committed_at
        });
      }
      const ticket=this.#db.prepare("SELECT * FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get(ticketId);
      if(!ticket||ticket.payload_fingerprint!==payloadFingerprint||ticket.approved_by!==subject||
         ticket.approval_idempotency_key!==approvalIdempotencyKey||ticket.approved_at===null||
         ticket.consumed_at!==null||committedAt<ticket.approved_at||committedAt>=ticket.expires_at||
         committedAt>transactionNow||transactionNow<ticket.approved_at||transactionNow>=ticket.expires_at)
        throw new Error("RECOVERY_APPROVAL_NOT_VALID");
      const keys=["streamKey","lastSuccessfulHighWaterBillId","targetHighWaterBillId",
        "inProgressAfterBillId","cycleMaxBillId","status","cycleStartedAt","updatedAt","pagesCommitted","rowsCommitted"];
      const state={};
      for(const key of keys) state[key]=expectedState?.[key] ?? null;
      if(JSON.stringify(state)!==ticket.expected_state_json) throw new Error("RECOVERY_APPROVAL_STATE_MISMATCH");
      const current=this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_state WHERE stream_key=?").get(state.streamKey);
      if(!current||current.status!=="HISTORY_GAP"||
         current.last_successful_high_water_bill_id!==state.lastSuccessfulHighWaterBillId||
         current.target_high_water_bill_id!==state.targetHighWaterBillId||
         current.in_progress_after_bill_id!==state.inProgressAfterBillId||
         current.cycle_max_bill_id!==state.cycleMaxBillId||
         current.cycle_started_at!==state.cycleStartedAt||current.updated_at!==state.updatedAt||
         current.pages_committed!==state.pagesCommitted||current.rows_committed!==state.rowsCommitted)
        throw new Error("RECOVERY_GAP_STATE_CHANGED");
      if(fromBillIdExclusive!==state.lastSuccessfulHighWaterBillId||
         toBillIdInclusive!==state.cycleMaxBillId||
         BigInt(toBillIdInclusive)<=BigInt(fromBillIdExclusive)||
         !records.length||records[0]?.billId!==toBillIdInclusive)
        throw new Error("RECOVERY_COVERAGE_STATE_MISMATCH");
      let previous=BigInt(toBillIdInclusive);
      const ids=new Set();
      for(const row of records) {
        if(!row||typeof row.billId!=="string"||!/^\d{1,24}$/.test(row.billId)||
           BigInt(row.billId)>previous||BigInt(row.billId)<=BigInt(fromBillIdExclusive)||ids.has(row.billId))
          throw new Error("RECOVERY_RECORD_ORDER_OR_RANGE_INVALID");
        ids.add(row.billId);previous=BigInt(row.billId);
      }
      const isBills=state.streamKey==="okx_demo_account_bills:USDT";
      let recoveredRows=0;
      if(isBills) {
        if(events.length) throw new Error("RECOVERY_ACCOUNT_BILLS_CANNOT_CREATE_PNL");
        const insert=this.#db.prepare("INSERT INTO okx_demo_account_bills (bill_id,occurred_at,bill_type,bill_sub_type,balance_change_usdt,raw_json) VALUES (?,?,?,?,?,?)");
        for(const row of records) {
          if(row.ccy!=="USDT"||typeof row.ts!=="string"||!/^\d{13}$/.test(row.ts)||
             typeof row.type!=="string"||!/^\d+$/.test(row.type)||
             typeof row.subType!=="string"||!/^\d+$/.test(row.subType)||
             typeof row.balChg!=="string"||!Number.isFinite(Number(row.balChg)))
            throw new Error("RECOVERY_ACCOUNT_BILL_INVALID");
          const rawJson=JSON.stringify(row);
          const existing=this.#db.prepare("SELECT raw_json FROM okx_demo_account_bills WHERE bill_id=?").get(row.billId);
          if(existing) {
            const canonical=value=>JSON.stringify(Object.keys(value).sort().map(key=>[key,value[key]]));
            if(canonical(JSON.parse(existing.raw_json))!==canonical(row))
              throw new Error("RECOVERY_ACCOUNT_BILL_PAYLOAD_MISMATCH");
            continue;
          }
          insert.run(row.billId,Number(row.ts),row.type,row.subType,Number(row.balChg),rawJson);
          recoveredRows += 1;
        }
      } else {
        const match=state.streamKey.match(/^okx_demo_(fills|funding):(BTC|ETH)-USDT-SWAP$/);
        if(!match) throw new Error("RECOVERY_PNL_STREAM_INVALID");
        const kind=match[1],instrument=match[2]+"-USDT-SWAP";
        // Fill recovery progress counts only newly appended realized-PnL events.
        // Funding rows remain raw evidence rows and are counted by the persisted cursor.
        const committedCursor=BigInt(state.inProgressAfterBillId);
        if(kind!=="fills") recoveredRows=records.filter(row=>BigInt(row.billId)<committedCursor).length;
        const expected=new Set();
        for(const row of records) {
          if(row.instType!=="SWAP"||row.instId!==instrument||typeof row.billId!=="string")
            throw new Error("RECOVERY_PNL_RECORD_STREAM_MISMATCH");
          if(kind==="fills") expected.add(row.billId);
          else if(row.type!=="8"||row.ccy!=="USDT"||row.mgnMode!=="isolated") throw new Error("RECOVERY_FUNDING_RECORD_INVALID");
          else if(["173","174"].includes(row.subType)) expected.add(row.billId);
        }
        const actual=new Set();
        for(const event of events) {
          const prefix=instrument+":";
          const billId=typeof event?.sourceRef==="string"&&event.sourceRef.startsWith(prefix)?event.sourceRef.slice(prefix.length):"";
          const source="okx_demo_"+kind;
          if(!expected.has(billId)||actual.has(billId)||event.source!==source||
             event.eventId!==source+":"+instrument+":"+billId||event.details?.instrumentId!==instrument||
             !validTime(event.occurredAt)||!validFinite(event.pnlUsdt))
            throw new Error("RECOVERY_PNL_EVENT_SET_INVALID");
          actual.add(billId);
        }
        if(actual.size!==expected.size) throw new Error("RECOVERY_PNL_EVENT_SET_INCOMPLETE");
        for(const event of events) {
          const appended=this.#appendRecord({
            eventId:event.eventId,eventType:"realized_pnl",occurredAt:event.occurredAt,
            pnlUsdt:event.pnlUsdt,equityUsdt:null,source:event.source,sourceRef:event.sourceRef,
            detailsJson:safeDetails(event.details)
          });
          if(kind==="fills" && appended.appended) recoveredRows += 1;
        }
      }
      const rows=current.rows_committed+recoveredRows;
      this.#db.prepare("UPDATE okx_demo_incremental_refresh_state SET last_successful_high_water_bill_id=?,target_high_water_bill_id=?,in_progress_after_bill_id=NULL,status='COMPLETE',updated_at=?,pages_committed=pages_committed+1,rows_committed=? WHERE stream_key=?")
        .run(toBillIdInclusive,toBillIdInclusive,committedAt,rows,state.streamKey);
      this.#db.prepare("INSERT INTO okx_demo_incremental_refresh_audit (stream_key,cursor_bill_id,target_high_water_bill_id,status,committed_at,page_rows,pages_committed,rows_committed) VALUES (?,?,?,'COMPLETE',?,?,?,?)")
        .run(state.streamKey,toBillIdInclusive,toBillIdInclusive,committedAt,recoveredRows,current.pages_committed+1,rows);
      this.#db.prepare("UPDATE demo_history_recovery_approval_tickets SET consumed_at=? WHERE ticket_id=?")
        .run(committedAt,ticketId);
      this.#db.prepare("INSERT INTO demo_history_recovery_approval_audit (event_id,ticket_id,event_type,occurred_at,actor,payload_fingerprint,idempotency_key,details_json) VALUES (?,?, 'consumed', ?,?,?,?,'{}')")
        .run("consumed:"+ticketId,ticketId,committedAt,subject,payloadFingerprint,"consumed:"+approvalIdempotencyKey);
      this.#db.prepare("INSERT INTO demo_history_recovery_attestations (attestation_id,ticket_id,stream_key,account_scope,payload_fingerprint,evidence_sha256,from_bill_id_exclusive,to_bill_id_inclusive,row_count,reviewer_subject,committed_at,idempotency_key,recovered_rows) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(attestationId,ticketId,state.streamKey,accountScope,payloadFingerprint,evidenceSha256,
          fromBillIdExclusive,toBillIdInclusive,records.length,subject,committedAt,approvalIdempotencyKey,recoveredRows);
      return Object.freeze({attestationId,duplicate:false,status:"COMPLETE",streamKey:state.streamKey,
        recoveredRows,evidenceRows:records.length,reviewerSubject:subject,committedAt});
    });
  }

  getHistoryRecoveryAttestationByIdempotencyKey(idempotencyKey) {
    if (!validText(idempotencyKey) || idempotencyKey.length>128) throw new Error("INVALID_RECOVERY_IDEMPOTENCY_KEY");
    const row=this.#db.prepare("SELECT * FROM demo_history_recovery_attestations WHERE idempotency_key=?").get(idempotencyKey);
    return row ? Object.freeze({
      attestationId:row.attestation_id,ticketId:row.ticket_id,streamKey:row.stream_key,
      accountScope:row.account_scope,payloadFingerprint:row.payload_fingerprint,
      evidenceSha256:row.evidence_sha256,fromBillIdExclusive:row.from_bill_id_exclusive,
      toBillIdInclusive:row.to_bill_id_inclusive,rowCount:row.row_count,
      reviewerSubject:row.reviewer_subject,committedAt:row.committed_at,idempotencyKey:row.idempotency_key,
      recoveredRows:row.recovered_rows
    }) : null;
  }

  getHistoryRecoveryApprovalTicket(ticketId) {
    if (!validText(ticketId)) throw new Error("INVALID_RECOVERY_TICKET_ID");
    const row=this.#db.prepare("SELECT * FROM demo_history_recovery_approval_tickets WHERE ticket_id=?").get(ticketId);
    if (!row) return null;
    let expectedState;
    try { expectedState=JSON.parse(row.expected_state_json); } catch { throw new Error("RECOVERY_TICKET_STATE_CORRUPT"); }
    return Object.freeze({
      ticketId:row.ticket_id,payloadFingerprint:row.payload_fingerprint,expectedState,
      issuedApprovalIdempotencyKey:row.issued_approval_idempotency_key,
      createdAt:row.created_at,expiresAt:row.expires_at,approvedAt:row.approved_at,
      approvedBy:row.approved_by,approvalIdempotencyKey:row.approval_idempotency_key,
      consumedAt:row.consumed_at
    });
  }

  getIncrementalRefreshAudit(streamKey) {
    return this.#db.prepare("SELECT * FROM okx_demo_incremental_refresh_audit WHERE stream_key=? ORDER BY audit_id")
      .all(streamKey).map(row=>({streamKey:row.stream_key,cursorBillId:row.cursor_bill_id,
        targetHighWaterBillId:row.target_high_water_bill_id,status:row.status,committedAt:row.committed_at,
        pageRows:row.page_rows,pagesCommitted:row.pages_committed,rowsCommitted:row.rows_committed}));
  }
}
