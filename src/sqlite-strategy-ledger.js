import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const migrationPath = fileURLToPath(new URL("../migrations/002_strategy_ledger.sql", import.meta.url));
const migrationSql = readFileSync(migrationPath, "utf8");
const validText = value => typeof value === "string" && value.trim().length > 0;
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const validFinite = value => typeof value === "number" && Number.isFinite(value);
const safeDetails = value => {
  if (value === undefined) return "{}";
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_LEDGER_DETAILS");
  const json = JSON.stringify(value);
  if (typeof json !== "string" || Buffer.byteLength(json) > 8192) throw new Error("INVALID_LEDGER_DETAILS");
  return json;
};

export class SqliteStrategyLedger {
  #db;

  constructor({ filename } = {}) {
    if (!validText(filename)) throw new Error("INVALID_DATABASE_FILENAME");
    this.#db = new DatabaseSync(filename);
    this.#db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.#db.exec(migrationSql);
  }

  close() { this.#db.close(); }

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

  #append(record) {
    return this.#transaction(() => {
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
    });
  }

  appendRealizedPnl({ eventId, occurredAt, pnlUsdt, source, sourceRef, details } = {}) {
    if (!validText(eventId) || !validTime(occurredAt) || !validFinite(pnlUsdt) ||
        !validText(source) || !validText(sourceRef)) throw new Error("INVALID_REALIZED_PNL_EVENT");
    return this.#append({
      eventId, eventType: "realized_pnl", occurredAt, pnlUsdt, equityUsdt: null,
      source, sourceRef, detailsJson: safeDetails(details)
    });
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
}
