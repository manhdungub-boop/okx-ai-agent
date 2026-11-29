import { auditPaperLedgerIntegrity } from "./paper-ledger-integrity.js";

const text = value => typeof value === "string" && value.trim().length > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;

/**
 * Produces a read-only recovery assessment after a paper-ledger process restart.
 * The caller opens the existing SQLite ledger; this function only reads it.
 */
export function buildPaperRecoveryReport({
  ledger, marks = {}, nowMs, maxSnapshotAgeMs = 300_000, toleranceUsdt = 1e-8
} = {}) {
  if (!ledger || typeof ledger.getAuditEvents !== "function" ||
      typeof ledger.getPortfolio !== "function" || typeof ledger.getControlState !== "function" ||
      typeof ledger.getEquitySnapshots !== "function") {
    throw new Error("PAPER_RECOVERY_LEDGER_REQUIRED");
  }
  if (!timestamp(nowMs) || !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 0 ||
      !finite(toleranceUsdt) || toleranceUsdt < 0 ||
      !marks || typeof marks !== "object" || Array.isArray(marks)) {
    throw new Error("PAPER_RECOVERY_INPUT_INVALID");
  }

  const events = ledger.getAuditEvents();
  const snapshots = ledger.getEquitySnapshots();
  const integrity = auditPaperLedgerIntegrity({ ledger, marks, toleranceUsdt });
  const diagnostics = [];
  const add = (code, severity, details = null) => diagnostics.push(Object.freeze({ code, severity, details }));

  let previousEventTime = -1;
  const timestampRegressions = [];
  for (const event of events) {
    if (!timestamp(event.occurredAt)) continue;
    if (event.occurredAt < previousEventTime) {
      timestampRegressions.push({ eventId: event.eventId, occurredAt: event.occurredAt, previousEventTime });
    }
    previousEventTime = event.occurredAt;
  }
  if (timestampRegressions.length) add("EVENT_TIME_ORDER_REGRESSION", "warning", timestampRegressions);
  else add("EVENT_APPEND_ORDER_VALID", "info", { eventCount: events.length });

  const latestSnapshot = snapshots.length ? snapshots[snapshots.length - 1] : null;
  if (!latestSnapshot) {
    add("EQUITY_SNAPSHOT_HISTORY_MISSING", "warning");
  } else {
    const ageMs = nowMs - latestSnapshot.occurredAt;
    if (ageMs < 0) add("LATEST_EQUITY_SNAPSHOT_IN_FUTURE", "error", { occurredAt: latestSnapshot.occurredAt, nowMs });
    else if (ageMs > maxSnapshotAgeMs) add("LATEST_EQUITY_SNAPSHOT_STALE", "warning", { ageMs, maxSnapshotAgeMs });
    else add("LATEST_EQUITY_SNAPSHOT_FRESH", "info", { ageMs });
    if (latestSnapshot.portfolioEventCount < events.length) {
      add("EQUITY_SNAPSHOT_BEHIND_EVENT_STREAM", "warning", {
        snapshotEventCount: latestSnapshot.portfolioEventCount, currentEventCount: events.length,
        unreflectedEventCount: events.length - latestSnapshot.portfolioEventCount
      });
    } else {
      add("EQUITY_SNAPSHOT_CAUGHT_UP", "info", { eventCount: events.length });
    }
  }

  let portfolio = null;
  let portfolioReadError = null;
  try {
    portfolio = ledger.getPortfolio({ marks });
  } catch (error) {
    portfolioReadError = String(error?.message ?? error);
    add("PORTFOLIO_REPLAY_UNAVAILABLE", "error", portfolioReadError);
  }
  if (portfolio) {
    add("PORTFOLIO_REPLAY_AVAILABLE", "info", {
      eventCount: portfolio.eventCount,
      positionCount: Object.values(portfolio.positions).filter(position => position.quantity !== 0).length,
      halted: ledger.getControlState().halted
    });
  }

  if (integrity.status !== "passed") {
    add("LEDGER_INTEGRITY_FAILED", "error", integrity.failedChecks);
  } else {
    add("LEDGER_INTEGRITY_PASSED", "info", { checkCount: integrity.checks.length });
  }

  const hasErrors = diagnostics.some(item => item.severity === "error") || integrity.status !== "passed";
  const hasWarnings = diagnostics.some(item => item.severity === "warning");
  const status = hasErrors ? "blocked" : hasWarnings ? "attention_required" : "ready";
  const control = ledger.getControlState();
  return Object.freeze({
    reportType: "PAPER_LEDGER_RECOVERY_ASSESSMENT",
    status,
    readOnly: true,
    asOfMs: nowMs,
    eventCount: events.length,
    equitySnapshotCount: snapshots.length,
    latestSnapshot: latestSnapshot ? Object.freeze({
      snapshotId: latestSnapshot.snapshotId,
      occurredAt: latestSnapshot.occurredAt,
      ageMs: nowMs - latestSnapshot.occurredAt,
      portfolioEventCount: latestSnapshot.portfolioEventCount
    }) : null,
    control: Object.freeze({ halted: control.halted, haltReason: control.haltReason }),
    replay: portfolio ? Object.freeze({
      available: true, realizedPnlUsdt: portfolio.realizedPnlUsdt,
      unrealizedPnlUsdt: portfolio.unrealizedPnlUsdt,
      totalPnlUsdt: portfolio.totalPnlUsdt,
      positions: portfolio.positions
    }) : Object.freeze({ available: false, error: portfolioReadError }),
    integrity,
    diagnostics: Object.freeze(diagnostics),
    recommendedAction: status === "blocked"
      ? "STOP_PAPER_ACTIVITY_AND_INVESTIGATE_WITHOUT_MODIFYING_THE_LEDGER"
      : status === "attention_required"
        ? "REVIEW_DIAGNOSTICS_THEN_CAPTURE_A_NEW_PAPER_EQUITY_SNAPSHOT_IF_MARKS_ARE_VERIFIED"
        : "PAPER_LEDGER_READ_ONLY_RECOVERY_CHECKS_PASSED",
    note: "No event repair, replay write-back, Kill Switch resume, exchange API call, or order execution is performed."
  });
}
