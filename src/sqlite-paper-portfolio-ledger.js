import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const migration = readFileSync(fileURLToPath(new URL("../migrations/007_paper_portfolio.sql", import.meta.url)), "utf8");
const text = value => typeof value === "string" && value.trim().length > 0;
const time = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const finite = value => typeof value === "number" && Number.isFinite(value);

function emptyState() {
  return { halted: false, haltReason: null, positions: {}, realizedPnlUsdt: 0, feesUsdt: 0, fundingUsdt: 0, eventCount: 0 };
}
function applyEvent(state, row) {
  const payload = JSON.parse(row.payload_json);
  if (row.event_type === "kill_switch_halted") {
    state.halted = true;
    state.haltReason = payload.reason;
  } else if (row.event_type === "kill_switch_resumed") {
    state.halted = false;
    state.haltReason = null;
  } else if (row.event_type === "fill") {
    if (!positive(payload.contractValue)) throw new Error("LEGACY_PAPER_FILL_REQUIRES_CONTRACT_RECONCILIATION");
    const current = state.positions[payload.instrument] ?? { quantity: 0, averageEntryPrice: 0, contractValue: payload.contractValue };
    const signed = payload.side === "buy" ? payload.quantity : -payload.quantity;
    if (current.quantity !== 0 && current.contractValue !== payload.contractValue) throw new Error("PAPER_CONTRACT_VALUE_CHANGED");
    const oldQty = current.quantity;
    const newQty = oldQty + signed;
    let realized = 0;
    if (oldQty !== 0 && Math.sign(oldQty) !== Math.sign(signed)) {
      const closed = Math.min(Math.abs(oldQty), payload.quantity);
      realized = closed * payload.contractValue * (payload.price - current.averageEntryPrice) * Math.sign(oldQty);
    }
    let averageEntryPrice;
    if (newQty === 0) averageEntryPrice = 0;
    else if (oldQty === 0 || Math.sign(oldQty) !== Math.sign(signed)) {
      averageEntryPrice = Math.abs(signed) > Math.abs(oldQty) ? payload.price : current.averageEntryPrice;
    } else {
      averageEntryPrice = (Math.abs(oldQty) * current.averageEntryPrice + payload.quantity * payload.price) / Math.abs(newQty);
    }
    state.positions[payload.instrument] = { quantity: newQty, averageEntryPrice, contractValue: payload.contractValue };
    state.realizedPnlUsdt += realized - payload.feesUsdt - payload.fundingUsdt;
    state.feesUsdt += payload.feesUsdt;
    state.fundingUsdt += payload.fundingUsdt;
  }
  state.eventCount += 1;
  return state;
}

export class SqlitePaperPortfolioLedger {
  #db;
  constructor({ filename } = {}) {
    if (!text(filename)) throw new Error("INVALID_DATABASE_FILENAME");
    this.#db = new DatabaseSync(filename);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.#db.exec(migration);
  }
  close() { this.#db.close(); }
  #transaction(fn) {
    this.#db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.#db.exec("COMMIT"); return result; }
    catch (error) { this.#db.exec("ROLLBACK"); throw error; }
  }
  #rows() {
    return this.#db.prepare("SELECT event_id,event_type,execution_id,occurred_at,payload_json FROM paper_portfolio_events ORDER BY rowid").all();
  }
  #state(rows = this.#rows()) {
    return rows.reduce((state, row) => applyEvent(state, row), emptyState());
  }
  #append({ eventId, eventType, executionId = null, occurredAt, payload }) {
    if (!text(eventId) || !time(occurredAt) || !payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("INVALID_PAPER_EVENT");
    }
    const payloadJson = JSON.stringify(payload);
    if (Buffer.byteLength(payloadJson) > 8192) throw new Error("PAPER_EVENT_TOO_LARGE");
    const prior = this.#db.prepare("SELECT event_type,execution_id,occurred_at,payload_json FROM paper_portfolio_events WHERE event_id=?").get(eventId);
    if (prior) {
      if (prior.event_type === eventType && prior.execution_id === executionId &&
          prior.occurred_at === occurredAt && prior.payload_json === payloadJson) {
        return { appended: false, duplicate: true, eventId };
      }
      throw new Error("PAPER_EVENT_ID_COLLISION");
    }
    this.#db.prepare("INSERT INTO paper_portfolio_events(event_id,event_type,execution_id,occurred_at,payload_json) VALUES(?,?,?,?,?)")
      .run(eventId, eventType, executionId, occurredAt, payloadJson);
    return { appended: true, duplicate: false, eventId };
  }
  recordFill({ eventId, executionId, occurredAt, instrument, side, quantity, contractValue, price, feesUsdt = 0, fundingUsdt = 0 } = {}) {
    if (!text(executionId) || !time(occurredAt) ||
        !["BTC-USDT-SWAP","ETH-USDT-SWAP"].includes(instrument) ||
        !["buy","sell"].includes(side) || !positive(quantity) || !positive(price) ||
        !positive(contractValue) || !nonNegative(feesUsdt) || !finite(fundingUsdt)) throw new Error("INVALID_PAPER_FILL");
    return this.#transaction(() => {
      const rows = this.#rows();
      const prior = rows.find(row => row.event_id === eventId);
      const payload = { instrument, side, quantity, contractValue, price, feesUsdt, fundingUsdt };
      if (prior) return this.#append({ eventId, eventType: "fill", executionId, occurredAt, payload });
      const state = this.#state(rows);
      if (state.halted) throw new Error("PAPER_KILL_SWITCH_ACTIVE");
      this.#append({ eventId, eventType: "fill", executionId, occurredAt, payload });
      return { appended: true, duplicate: false, eventId, portfolio: this.#state() };
    });
  }
  halt({ eventId, occurredAt, reason } = {}) {
    if (!text(reason) || reason.length > 500) throw new Error("INVALID_KILL_SWITCH_REASON");
    return this.#transaction(() => this.#append({
      eventId, eventType: "kill_switch_halted", occurredAt, payload: { reason }
    }));
  }
  resume({ eventId, occurredAt, actor, reason, confirmationPhrase } = {}) {
    if (!text(actor) || !text(reason) || confirmationPhrase !== "RESUME PAPER") {
      throw new Error("PAPER_RESUME_CONFIRMATION_REQUIRED");
    }
    return this.#transaction(() => this.#append({
      eventId, eventType: "kill_switch_resumed", occurredAt,
      payload: { actor, reason }
    }));
  }
  getControlState() {
    const state = this.#state();
    return Object.freeze({ halted: state.halted, haltReason: state.haltReason, eventCount: state.eventCount });
  }
  getPortfolio({ marks = {} } = {}) {
    const state = this.#state();
    let unrealizedPnlUsdt = 0;
    for (const [instrument, position] of Object.entries(state.positions)) {
      if (position.quantity === 0) continue;
      const mark = marks[instrument];
      if (!positive(mark)) throw new Error("FRESH_MARK_REQUIRED:" + instrument);
      unrealizedPnlUsdt += position.quantity * position.contractValue * (mark - position.averageEntryPrice);
    }
    return Object.freeze({
      ...state,
      positions: Object.freeze(Object.fromEntries(Object.entries(state.positions).map(([key,value]) => [key,Object.freeze({...value})]))),
      unrealizedPnlUsdt,
      totalPnlUsdt: state.realizedPnlUsdt + unrealizedPnlUsdt
    });
  }

  recordEquitySnapshot({ snapshotId, occurredAt, marks, markSource, marksAsOf, initialEquityUsdt } = {}) {
    if (!text(snapshotId) || !time(occurredAt) || !marks || typeof marks !== "object" ||
        Array.isArray(marks) || !text(markSource) || !time(marksAsOf) || marksAsOf > occurredAt ||
        !positive(initialEquityUsdt) || occurredAt - marksAsOf > 30_000) {
      throw new Error("INVALID_PAPER_EQUITY_SNAPSHOT");
    }
    return this.#transaction(() => {
      const state = this.#state();
      const portfolio = this.getPortfolio({ marks });
      const openPositions = Object.values(state.positions).some(position => position.quantity !== 0);
      if (openPositions && Object.entries(state.positions).some(([instrument, position]) =>
        position.quantity !== 0 && !positive(marks[instrument]))) {
        throw new Error("PAPER_EQUITY_MARK_REQUIRED");
      }
      const equityUsdt = initialEquityUsdt + portfolio.totalPnlUsdt;
      if (!Number.isFinite(equityUsdt) || equityUsdt < 0) throw new Error("PAPER_EQUITY_INVALID");
      const payload = {
        occurredAt, portfolioEventCount: state.eventCount, equityUsdt,
        realizedPnlUsdt: portfolio.realizedPnlUsdt,
        unrealizedPnlUsdt: portfolio.unrealizedPnlUsdt,
        markSource, marksAsOf, initialEquityUsdt, marksJson: JSON.stringify(marks)
      };
      const prior = this.#db.prepare("SELECT occurred_at,portfolio_event_count,equity_usdt,realized_pnl_usdt,unrealized_pnl_usdt,mark_source,marks_as_of,marks_json FROM paper_equity_snapshots WHERE snapshot_id=?").get(snapshotId);
      if (prior) {
        const same = prior.occurred_at === payload.occurredAt &&
          prior.portfolio_event_count === payload.portfolioEventCount &&
          prior.equity_usdt === payload.equityUsdt &&
          prior.realized_pnl_usdt === payload.realizedPnlUsdt &&
          prior.unrealized_pnl_usdt === payload.unrealizedPnlUsdt &&
          prior.mark_source === payload.markSource && prior.marks_as_of === payload.marksAsOf &&
          prior.marks_json === payload.marksJson;
        if (same) return { appended: false, duplicate: true, snapshotId };
        throw new Error("PAPER_EQUITY_SNAPSHOT_ID_COLLISION");
      }
      const latest = this.#db.prepare("SELECT occurred_at FROM paper_equity_snapshots ORDER BY occurred_at DESC, rowid DESC LIMIT 1").get();
      if (latest && occurredAt < latest.occurred_at) throw new Error("PAPER_EQUITY_SNAPSHOT_OUT_OF_ORDER");
      this.#db.prepare("INSERT INTO paper_equity_snapshots(snapshot_id,occurred_at,portfolio_event_count,equity_usdt,realized_pnl_usdt,unrealized_pnl_usdt,mark_source,marks_as_of,marks_json) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(snapshotId, occurredAt, state.eventCount, equityUsdt, portfolio.realizedPnlUsdt,
          portfolio.unrealizedPnlUsdt, markSource, marksAsOf, payload.marksJson);
      return { appended: true, duplicate: false, snapshotId, equityUsdt };
    });
  }
  getEquitySnapshots() {
    return this.#db.prepare("SELECT snapshot_id,occurred_at,portfolio_event_count,equity_usdt,realized_pnl_usdt,unrealized_pnl_usdt,mark_source,marks_as_of,marks_json FROM paper_equity_snapshots ORDER BY occurred_at, rowid")
      .all().map(row => Object.freeze({
        snapshotId: row.snapshot_id, occurredAt: row.occurred_at,
        portfolioEventCount: row.portfolio_event_count, equityUsdt: row.equity_usdt,
        realizedPnlUsdt: row.realized_pnl_usdt, unrealizedPnlUsdt: row.unrealized_pnl_usdt,
        markSource: row.mark_source, marksAsOf: row.marks_as_of, marks: JSON.parse(row.marks_json)
      }));
  }
  getAuditEvents() {
    return this.#rows().map(row => ({
      eventId: row.event_id, eventType: row.event_type, executionId: row.execution_id,
      occurredAt: row.occurred_at, payload: JSON.parse(row.payload_json)
    }));
  }
}
