const MAX_ARCHIVE_ROWS = 50000;
const ALLOWED_STATES = new Set(["GENERATING", "REQUESTED_EXISTING", "READY", "FAILED"]);
function fail(code) { throw new Error(code); }
function rows(cursor) {
  if (!cursor || typeof cursor.toArray !== "function") fail("ARCHIVE_DO_SQL_CURSOR_INVALID");
  return cursor.toArray();
}
function targetKey({ year, quarter, type = null } = {}) {
  if (!Number.isSafeInteger(year) || year < 2021 || !["Q1","Q2","Q3","Q4"].includes(quarter) ||
      (type !== null && (typeof type !== "string" || !/^\d+(?:,\d+)*$/.test(type)))) fail("INVALID_ARCHIVE_TARGET");
  return `${year}:${quarter}:${type ?? "all"}`;
}
function validateRecord(row) {
  if (!row || typeof row !== "object" ||
      typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
      typeof row.ts !== "string" || !/^\d{13}$/.test(row.ts) ||
      typeof row.type !== "string" || !/^\d+$/.test(row.type) ||
      typeof row.subType !== "string" || !/^\d+$/.test(row.subType) ||
      typeof row.balChg !== "string" || !row.balChg.trim() || !Number.isFinite(Number(row.balChg)) || row.ccy !== "USDT") {
    fail("ARCHIVE_IMPORT_RECORD_INVALID");
  }
  return JSON.stringify(row);
}

/** Isolated SQLite-backed archive store. It never writes the trading/PnL ledger. */
export class OkxDemoAccountBillsArchiveStore {
  constructor(ctx) {
    if (!ctx?.storage?.sql || typeof ctx.storage.sql.exec !== "function" ||
        typeof ctx.storage.transactionSync !== "function") fail("ARCHIVE_DO_SQLITE_REQUIRED");
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    const schema = [
      "CREATE TABLE IF NOT EXISTS okx_demo_archive_workflow_state (target_key TEXT PRIMARY KEY, year INTEGER NOT NULL, quarter TEXT NOT NULL, archive_type TEXT, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS okx_demo_archive_daily_quota (utc_day TEXT PRIMARY KEY, request_count INTEGER NOT NULL CHECK(request_count >= 0))",
      "CREATE TABLE IF NOT EXISTS okx_demo_archive_imports (target_key TEXT PRIMARY KEY, sha256 TEXT NOT NULL, row_count INTEGER NOT NULL, novel_row_count INTEGER NOT NULL, committed_at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS okx_demo_archive_rows (bill_id TEXT PRIMARY KEY, target_key TEXT NOT NULL, occurred_at INTEGER NOT NULL, bill_type TEXT NOT NULL, bill_sub_type TEXT NOT NULL, balance_change_usdt REAL NOT NULL, raw_json TEXT NOT NULL, source_sha256 TEXT NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_okx_demo_archive_rows_target ON okx_demo_archive_rows(target_key, occurred_at, bill_id)",
      "CREATE TABLE IF NOT EXISTS okx_demo_archive_import_audit (audit_id INTEGER PRIMARY KEY AUTOINCREMENT, target_key TEXT NOT NULL, sha256 TEXT NOT NULL, row_count INTEGER NOT NULL, novel_row_count INTEGER NOT NULL, committed_at INTEGER NOT NULL)",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_archive_rows_no_update BEFORE UPDATE ON okx_demo_archive_rows BEGIN SELECT RAISE(ABORT, 'archive rows are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_archive_rows_no_delete BEFORE DELETE ON okx_demo_archive_rows BEGIN SELECT RAISE(ABORT, 'archive rows are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_archive_audit_no_update BEFORE UPDATE ON okx_demo_archive_import_audit BEGIN SELECT RAISE(ABORT, 'archive audit is append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_archive_audit_no_delete BEFORE DELETE ON okx_demo_archive_import_audit BEGIN SELECT RAISE(ABORT, 'archive audit is append-only'); END"
    ];
    for (const statement of schema) this.sql.exec(statement);
  }

  transaction(callback) {
    return this.ctx.storage.transactionSync(callback);
  }

  get({ year, quarter, type = null } = {}) {
    const key = targetKey({ year, quarter, type });
    const row = rows(this.sql.exec(
      "SELECT state_json FROM okx_demo_archive_workflow_state WHERE target_key = ?", key
    ))[0];
    return row ? JSON.parse(row.state_json) : null;
  }

  save(state) {
    if (!state || !ALLOWED_STATES.has(state.state) || !Number.isSafeInteger(state.updatedAt) ||
        Object.hasOwn(state, "fileHref") || Object.hasOwn(state, "downloadUrl")) {
      fail("ARCHIVE_STATE_INVALID_OR_CONTAINS_EPHEMERAL_URL");
    }
    const key = targetKey(state);
    const json = JSON.stringify(state);
    this.transaction(() => {
      const prior = rows(this.sql.exec(
        "SELECT year, quarter, archive_type FROM okx_demo_archive_workflow_state WHERE target_key = ?", key
      ))[0];
      if (prior && (prior.year !== state.year || prior.quarter !== state.quarter ||
          (prior.archive_type ?? null) !== (state.type ?? null))) fail("ARCHIVE_TARGET_IMMUTABLE");
      this.sql.exec(
        "INSERT INTO okx_demo_archive_workflow_state (target_key, year, quarter, archive_type, state_json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(target_key) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at",
        key, state.year, state.quarter, state.type ?? null, json, state.updatedAt
      );
    });
    return true;
  }

  claimDailyRequest({ now, maxRequests = 12 } = {}) {
    if (!Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(maxRequests) ||
        maxRequests < 1 || maxRequests > 12) fail("ARCHIVE_DAILY_QUOTA_ARGUMENT_INVALID");
    const day = new Date(now).toISOString().slice(0, 10);
    return this.transaction(() => {
      const current = rows(this.sql.exec(
        "SELECT request_count FROM okx_demo_archive_daily_quota WHERE utc_day = ?", day
      ))[0];
      const count = current?.request_count ?? 0;
      if (count >= maxRequests) return false;
      this.sql.exec(
        "INSERT INTO okx_demo_archive_daily_quota (utc_day, request_count) VALUES (?, 1) ON CONFLICT(utc_day) DO UPDATE SET request_count = excluded.request_count + okx_demo_archive_daily_quota.request_count",
        day
      );
      return true;
    });
  }

  importValidatedArchive({ year, quarter, type = null, sha256, records, now } = {}) {
    const key = targetKey({ year, quarter, type });
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
        !Array.isArray(records) || records.length > MAX_ARCHIVE_ROWS ||
        !Number.isSafeInteger(now) || now <= 0) fail("ARCHIVE_IMPORT_ARGUMENT_INVALID");
    const month = (Number(quarter.slice(1)) - 1) * 3;
    const quarterStart = Math.max(Date.UTC(year, month, 1), Date.UTC(2021, 1, 1));
    const quarterEnd = Date.UTC(year, month + 3, 1);
    const current = new Date(now);
    const currentQuarterStart = Date.UTC(current.getUTCFullYear(), Math.floor(current.getUTCMonth() / 3) * 3, 1);
    if (quarterStart >= currentQuarterStart) fail("CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE");
    const serialized = records.map(validateRecord);
    const ids = new Set();
    let previousId;
    for (const row of records) {
      const id = BigInt(row.billId);
      const timestamp = Number(row.ts);
      if (ids.has(row.billId)) fail("ARCHIVE_IMPORT_DUPLICATE_BILL_ID");
      if (previousId !== undefined && id >= previousId) fail("ARCHIVE_IMPORT_ORDER_INVALID");
      if (timestamp < quarterStart || timestamp >= quarterEnd) fail("ARCHIVE_IMPORT_OUTSIDE_QUARTER");
      ids.add(row.billId);
      previousId = id;
    }
    return this.transaction(() => {
      const priorImport = rows(this.sql.exec(
        "SELECT sha256, row_count, novel_row_count FROM okx_demo_archive_imports WHERE target_key = ?", key
      ))[0];
      if (priorImport) {
        if (priorImport.sha256 !== sha256 || priorImport.row_count !== records.length) {
          fail("ARCHIVE_IMPORT_TARGET_ALREADY_COMMITTED");
        }
        return Object.freeze({ staged: true, duplicate: true, targetKey: key,
          rowCount: priorImport.row_count, novelRowCount: priorImport.novel_row_count,
          importedToTradingLedger: false, complete: false, riskEngineEligible: false });
      }
      let novelRowCount = 0;
      for (let index = 0; index < records.length; index += 1) {
        const row = records[index], rawJson = serialized[index];
        const prior = rows(this.sql.exec(
          "SELECT raw_json FROM okx_demo_archive_rows WHERE bill_id = ?", row.billId
        ))[0];
        if (prior) {
          if (prior.raw_json !== rawJson) fail("ARCHIVE_OVERLAP_BILL_CONFLICT");
          continue;
        }
        this.sql.exec(
          "INSERT INTO okx_demo_archive_rows (bill_id, target_key, occurred_at, bill_type, bill_sub_type, balance_change_usdt, raw_json, source_sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          row.billId, key, Number(row.ts), row.type, row.subType, Number(row.balChg), rawJson, sha256
        );
        novelRowCount += 1;
      }
      this.sql.exec(
        "INSERT INTO okx_demo_archive_imports (target_key, sha256, row_count, novel_row_count, committed_at) VALUES (?, ?, ?, ?, ?)",
        key, sha256, records.length, novelRowCount, now
      );
      this.sql.exec(
        "INSERT INTO okx_demo_archive_import_audit (target_key, sha256, row_count, novel_row_count, committed_at) VALUES (?, ?, ?, ?, ?)",
        key, sha256, records.length, novelRowCount, now
      );
      return Object.freeze({ staged: true, duplicate: false, targetKey: key,
        rowCount: records.length, novelRowCount, importedToTradingLedger: false,
        complete: false, riskEngineEligible: false });
    });
  }

  getArchiveImport({ year, quarter, type = null } = {}) {
    const key = targetKey({ year, quarter, type });
    const row = rows(this.sql.exec(
      "SELECT sha256, row_count, novel_row_count, committed_at FROM okx_demo_archive_imports WHERE target_key = ?", key
    ))[0];
    return row ? Object.freeze({ targetKey: key, sha256: row.sha256, rowCount: row.row_count,
      novelRowCount: row.novel_row_count, committedAt: row.committed_at,
      importedToTradingLedger: false, complete: false, riskEngineEligible: false }) : null;
  }
}

export function createOkxDemoAccountBillsArchiveStoreRpcClass(DurableObjectBase, StoreClass = OkxDemoAccountBillsArchiveStore) {
  if (typeof DurableObjectBase !== "function" || typeof StoreClass !== "function") fail("ARCHIVE_DO_RPC_CONFIGURATION_INVALID");
  return class OkxDemoAccountBillsArchiveStoreRpc extends DurableObjectBase {
    constructor(ctx, env) { super(ctx, env); this.store = new StoreClass(ctx); }
    get(input) { return this.store.get(input); }
    save(input) { return this.store.save(input); }
    claimDailyRequest(input) { return this.store.claimDailyRequest(input); }
    importValidatedArchive(input) { return this.store.importValidatedArchive(input); }
    getArchiveImport(input) { return this.store.getArchiveImport(input); }
  };
}
