import { reconcilePaperLedgerWithFifo } from "./paper-performance-report.js";

const text = value => typeof value === "string" && value.trim().length > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const finite = value => typeof value === "number" && Number.isFinite(value);

function addCheck(checks, name, passed, details = null) {
  checks.push(Object.freeze({ name, status: passed ? "passed" : "failed", details }));
}

/**
 * Read-only consistency audit for the local append-only paper ledger.
 * It never writes, repairs, resumes, or submits exchange orders.
 */
export function auditPaperLedgerIntegrity({ ledger, marks = {}, toleranceUsdt = 1e-8 } = {}) {
  if (!ledger || typeof ledger.getAuditEvents !== "function" ||
      typeof ledger.getPortfolio !== "function" || typeof ledger.getControlState !== "function" ||
      typeof ledger.getEquitySnapshots !== "function") {
    throw new Error("PAPER_INTEGRITY_LEDGER_REQUIRED");
  }
  if (!marks || typeof marks !== "object" || Array.isArray(marks) ||
      !finite(toleranceUsdt) || toleranceUsdt < 0) {
    throw new Error("PAPER_INTEGRITY_INPUT_INVALID");
  }

  const checks = [];
  const events = ledger.getAuditEvents();
  const snapshots = ledger.getEquitySnapshots();
  const ids = new Set();
  const quantities = {};
  const contractValues = {};
  let expectedHalted = false;
  let expectedHaltReason = null;
  let validEvents = Array.isArray(events);

  if (validEvents) {
    for (const event of events) {
      if (!event || !text(event.eventId) || ids.has(event.eventId) ||
          !timestamp(event.occurredAt) || !["fill", "kill_switch_halted", "kill_switch_resumed"].includes(event.eventType)) {
        validEvents = false;
        break;
      }
      ids.add(event.eventId);
      if (event.eventType === "fill") {
        const fill = event.payload;
        if (!text(event.executionId) || !fill || !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(fill.instrument) ||
            !["buy", "sell"].includes(fill.side) || !positive(fill.quantity) ||
            !positive(fill.price) || !positive(fill.contractValue) || !nonNegative(fill.feesUsdt) || !finite(fill.fundingUsdt)) {
          validEvents = false;
          break;
        }
        quantities[fill.instrument] = (quantities[fill.instrument] ?? 0) +
          (fill.side === "buy" ? fill.quantity : -fill.quantity);
        contractValues[fill.instrument] = fill.contractValue;
        if (!finite(quantities[fill.instrument])) { validEvents = false; break; }
      } else if (event.eventType === "kill_switch_halted") {
        if (event.executionId !== null || !event.payload || !text(event.payload.reason)) {
          validEvents = false;
          break;
        }
        expectedHalted = true;
        expectedHaltReason = event.payload.reason;
      } else {
        if (event.executionId !== null || !event.payload || !text(event.payload.actor) || !text(event.payload.reason)) {
          validEvents = false;
          break;
        }
        expectedHalted = false;
        expectedHaltReason = null;
      }
    }
  }
  addCheck(checks, "event_stream_valid", validEvents, { eventCount: Array.isArray(events) ? events.length : null });

  let portfolio = null;
  try {
    if (validEvents) portfolio = ledger.getPortfolio({ marks });
  } catch (error) {
    addCheck(checks, "portfolio_readable", false, String(error?.message ?? error));
  }
  if (portfolio) {
    addCheck(checks, "portfolio_event_count_matches", portfolio.eventCount === events.length,
      { ledger: portfolio.eventCount, audit: events.length });
    const actual = portfolio.positions ?? {};
    const instruments = new Set([...Object.keys(quantities), ...Object.keys(actual)]);
    const mismatches = [];
    for (const instrument of instruments) {
      const expected = quantities[instrument] ?? 0;
      const received = actual[instrument]?.quantity ?? 0;
      if (!finite(received) || Math.abs(expected - received) > toleranceUsdt ||
          (expected !== 0 && actual[instrument]?.contractValue !== contractValues[instrument])) {
        mismatches.push({ instrument, expectedQuantity: expected, actualQuantity: received });
      }
    }
    addCheck(checks, "position_quantities_match_event_replay", mismatches.length === 0, mismatches);
    const control = ledger.getControlState();
    addCheck(checks, "kill_switch_matches_event_replay",
      control.halted === expectedHalted && control.haltReason === expectedHaltReason,
      { expectedHalted, expectedHaltReason, actualHalted: control.halted, actualHaltReason: control.haltReason });
    try {
      const fifo = reconcilePaperLedgerWithFifo({
        events, ledgerRealizedPnlUsdt: portfolio.realizedPnlUsdt, toleranceUsdt
      });
      addCheck(checks, "fifo_realized_pnl_reconciled", fifo.status === "matched", {
        differenceUsdt: fifo.differenceUsdt, toleranceUsdt
      });
    } catch (error) {
      addCheck(checks, "fifo_realized_pnl_reconciled", false, String(error?.message ?? error));
    }
  }

  let snapshotsValid = Array.isArray(snapshots);
  const snapshotTemporalMismatches = [];
  let priorTime = -1;
  let priorEventCount = -1;
  const snapshotIds = new Set();
  if (snapshotsValid) {
    for (const snapshot of snapshots) {
      if (!snapshot || !text(snapshot.snapshotId) || snapshotIds.has(snapshot.snapshotId) ||
          !timestamp(snapshot.occurredAt) || snapshot.occurredAt < priorTime ||
          !Number.isSafeInteger(snapshot.portfolioEventCount) || snapshot.portfolioEventCount < 0 ||
          snapshot.portfolioEventCount > events.length || snapshot.portfolioEventCount < priorEventCount ||
          !finite(snapshot.equityUsdt) || snapshot.equityUsdt < 0 ||
          !timestamp(snapshot.marksAsOf) || snapshot.marksAsOf > snapshot.occurredAt ||
          !text(snapshot.markSource) || !snapshot.marks || typeof snapshot.marks !== "object" ||
          Array.isArray(snapshot.marks)) {
        snapshotsValid = false;
        break;
      }
      const includedAfterSnapshot = events.slice(0, snapshot.portfolioEventCount).filter(event => event.occurredAt > snapshot.occurredAt);
      if (includedAfterSnapshot.length) snapshotTemporalMismatches.push({ snapshotId: snapshot.snapshotId, eventIdsAfterSnapshotTime: includedAfterSnapshot.map(event => event.eventId) });
      snapshotIds.add(snapshot.snapshotId);
      priorTime = snapshot.occurredAt;
      priorEventCount = snapshot.portfolioEventCount;
    }
  }
  addCheck(checks, "equity_snapshots_consistent", snapshotsValid,
    { snapshotCount: Array.isArray(snapshots) ? snapshots.length : null, eventCount: Array.isArray(events) ? events.length : null });

  addCheck(checks, "snapshot_event_prefix_temporally_consistent", snapshotTemporalMismatches.length === 0, snapshotTemporalMismatches);
  const failed = checks.filter(check => check.status === "failed");
  return Object.freeze({
    reportType: "PAPER_LEDGER_INTEGRITY_AUDIT",
    status: failed.length === 0 ? "passed" : "failed",
    readOnly: true,
    eventCount: Array.isArray(events) ? events.length : null,
    equitySnapshotCount: Array.isArray(snapshots) ? snapshots.length : null,
    checks: Object.freeze(checks),
    failedChecks: Object.freeze(failed.map(check => check.name)),
    note: "Read-only consistency checks only; no event repair, exchange reconciliation, or order execution."
  });
}
