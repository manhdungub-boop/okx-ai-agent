const text = value => typeof value === "string" && value.trim().length > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

/**
 * Captures one durable paper-equity snapshot when the configured interval is due.
 * This is an invocation-driven service, not a daemon: the caller supplies time,
 * marks, provenance and initial equity. It has no timers, exchange client or
 * order-execution capability.
 */
export function capturePaperEquitySnapshot({
  ledger, nowMs, intervalMs = 60_000, marks = {}, markSource,
  marksAsOfMs, initialEquityUsdt, maxMarkAgeMs = 30_000
} = {}) {
  if (!ledger || typeof ledger.getEquitySnapshots !== "function" ||
      typeof ledger.recordEquitySnapshot !== "function") {
    throw new Error("PAPER_SNAPSHOT_LEDGER_REQUIRED");
  }
  if (!timestamp(nowMs) || !positiveInteger(intervalMs) ||
      !Number.isSafeInteger(maxMarkAgeMs) || maxMarkAgeMs < 0) {
    throw new Error("PAPER_SNAPSHOT_SCHEDULE_INVALID");
  }
  if (!text(markSource) || !timestamp(marksAsOfMs) || marksAsOfMs > nowMs ||
      nowMs - marksAsOfMs > maxMarkAgeMs) {
    throw new Error("PAPER_SNAPSHOT_FRESH_MARKS_REQUIRED");
  }
  if (!marks || typeof marks !== "object" || Array.isArray(marks) ||
      typeof initialEquityUsdt !== "number" || !Number.isFinite(initialEquityUsdt) ||
      initialEquityUsdt <= 0) {
    throw new Error("PAPER_SNAPSHOT_INPUT_INVALID");
  }

  const snapshots = ledger.getEquitySnapshots();
  const last = snapshots.length ? snapshots[snapshots.length - 1] : null;
  if (last && (!timestamp(last.occurredAt) || last.occurredAt > nowMs)) {
    throw new Error("PAPER_SNAPSHOT_HISTORY_INVALID");
  }
  if (last && nowMs - last.occurredAt < intervalMs) {
    return Object.freeze({
      captured: false, reason: "INTERVAL_NOT_DUE",
      nextDueAtMs: last.occurredAt + intervalMs,
      lastSnapshotAtMs: last.occurredAt
    });
  }

  const snapshotId = "paper-equity:" + nowMs;
  const result = ledger.recordEquitySnapshot({
    snapshotId, occurredAt: nowMs, marks, markSource,
    marksAsOf: marksAsOfMs, initialEquityUsdt
  });
  return Object.freeze({
    captured: result.appended === true,
    duplicate: result.duplicate === true,
    reason: result.duplicate ? "IDEMPOTENT_DUPLICATE" : "CAPTURED",
    snapshotId,
    equityUsdt: result.equityUsdt ?? null,
    nextDueAtMs: nowMs + intervalMs
  });
}
