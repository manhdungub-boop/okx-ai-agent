const INSTRUMENTS = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];
const PNL_STREAMS = INSTRUMENTS.flatMap(instId => [
  `okx_demo_fills:${instId}`,
  `okx_demo_funding:${instId}`
]);
const POSITION_STREAMS = INSTRUMENTS.map(instId => `okx_demo_positions_history:${instId}`);
const ACCOUNT_BILLS_STREAM = "okx_demo_account_bills:USDT";

function fail(code) { throw new Error(code); }
function validCount(value) { return Number.isSafeInteger(value) && value >= 0; }

function auditTimeline({ streamKey, audit, checkpoint, cursorField, allowDuplicateTerminalCursor = false }) {
  if (!Array.isArray(audit)) fail("IMPORT_AUDIT_TRAIL_INVALID");
  if (audit.length === 0) {
    if (checkpoint !== null && checkpoint !== undefined) fail("IMPORT_CHECKPOINT_WITHOUT_AUDIT");
    return { streamKey, pages: 0, rows: 0, complete: false, cursor: null };
  }

  let previousCursor = null;
  let previousRows = 0;
  let previousTime = -1;
  let completed = false;
  for (let index = 0; index < audit.length; index += 1) {
    const entry = audit[index];
    if (!entry || entry.streamKey !== streamKey ||
        entry.pagesCommitted !== index + 1 ||
        !validCount(entry.pageRows) || !validCount(entry.rowsCommitted) ||
        !Number.isSafeInteger(entry.committedAt) || entry.committedAt < previousTime ||
        typeof entry.complete !== "boolean") {
      fail("IMPORT_AUDIT_ENTRY_INVALID");
    }
    if (completed) fail("IMPORT_AUDIT_AFTER_COMPLETION");
    if (entry.rowsCommitted < previousRows ||
        entry.rowsCommitted - previousRows > entry.pageRows) {
      fail("IMPORT_AUDIT_ROW_COUNT_INVALID");
    }
    const cursor = entry[cursorField] ?? null;
    if (cursor !== null && (typeof cursor !== "string" ||
        !(cursorField === "cursorBillId" ? /^\d{1,24}$/ : /^\d{13}$/).test(cursor))) {
      fail("IMPORT_AUDIT_CURSOR_INVALID");
    }
    if (previousCursor !== null && cursor !== null) {
      const didAdvance = cursorField === "cursorBillId"
        ? BigInt(cursor) < BigInt(previousCursor)
        : Number(cursor) < Number(previousCursor);
      if (!didAdvance) {
        const terminalSameCursor = allowDuplicateTerminalCursor &&
          entry.complete && entry.pageRows === 0 && cursor === previousCursor;
        if (!terminalSameCursor) fail("IMPORT_AUDIT_CURSOR_NOT_ADVANCING");
      }
    }
    if (previousCursor !== null && cursor === null &&
        !(entry.complete && entry.pageRows === 0)) {
      fail("IMPORT_AUDIT_CURSOR_DISAPPEARED");
    }
    previousCursor = cursor ?? previousCursor;
    previousRows = entry.rowsCommitted;
    previousTime = entry.committedAt;
    completed = entry.complete;
  }

  const last = audit.at(-1);
  if (!checkpoint || checkpoint.streamKey !== streamKey ||
      checkpoint.pagesCommitted !== last.pagesCommitted ||
      checkpoint.rowsCommitted !== last.rowsCommitted ||
      checkpoint.complete !== last.complete ||
      checkpoint.updatedAt !== last.committedAt ||
      (checkpoint[cursorField] ?? null) !== (last[cursorField] ?? null)) {
    fail("IMPORT_CHECKPOINT_AUDIT_MISMATCH");
  }
  return {
    streamKey, pages: last.pagesCommitted, rows: last.rowsCommitted,
    complete: last.complete, cursor: last[cursorField] ?? null
  };
}

/**
 * Read-only integrity audit for the six bounded Demo history import streams and account bills.
 * It checks append-only checkpoint timelines against current SQLite state and
 * persisted imported-event/position counts. It never repairs or mutates data.
 */
export function auditOkxDemoImportIntegrity({ mode, ledger } = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!ledger ||
      typeof ledger.getImportCheckpoint !== "function" ||
      typeof ledger.getImportCheckpointAudit !== "function" ||
      typeof ledger.getPositionsHistoryCheckpoint !== "function" ||
      typeof ledger.getPositionsHistoryCheckpointAudit !== "function" ||
      typeof ledger.getPositionsHistory !== "function" ||
      typeof ledger.getAccountBillsCheckpoint !== "function" ||
      typeof ledger.getAccountBillsCheckpointAudit !== "function" ||
      typeof ledger.getAccountBills !== "function" ||
      typeof ledger.getEvents !== "function") {
    fail("IMPORT_INTEGRITY_LEDGER_REQUIRED");
  }

  const events = ledger.getEvents({ eventType: "realized_pnl" });
  if (!Array.isArray(events)) fail("IMPORT_INTEGRITY_EVENTS_INVALID");
  const pnlStreams = PNL_STREAMS.map(streamKey => {
    const checkpoint = ledger.getImportCheckpoint(streamKey);
    const audit = ledger.getImportCheckpointAudit(streamKey);
    const summary = auditTimeline({
      streamKey, audit, checkpoint, cursorField: "cursorBillId"
    });
    const [, sourceKind, instId] = streamKey.match(/^(okx_demo_(?:fills|funding)):(BTC|ETH)-USDT-SWAP$/);
    const expectedEvents = events.filter(event =>
      event.source === sourceKind && event.details?.instrumentId === `${instId}-USDT-SWAP`
    ).length;
    if (expectedEvents !== summary.rows) fail("IMPORT_INTEGRITY_PNL_EVENT_COUNT_MISMATCH");
    return Object.freeze({ ...summary, persistedEventCount: expectedEvents });
  });

  const positionStreams = POSITION_STREAMS.map(streamKey => {
    const checkpoint = ledger.getPositionsHistoryCheckpoint(streamKey);
    const audit = ledger.getPositionsHistoryCheckpointAudit(streamKey);
    const summary = auditTimeline({
      streamKey, audit, checkpoint, cursorField: "cursorUTime",
      allowDuplicateTerminalCursor: true
    });
    const instId = streamKey.slice("okx_demo_positions_history:".length);
    const persistedRecords = ledger.getPositionsHistory(instId);
    if (!Array.isArray(persistedRecords) || persistedRecords.length !== summary.rows) {
      fail("IMPORT_INTEGRITY_POSITION_COUNT_MISMATCH");
    }
    return Object.freeze({ ...summary, persistedRecordCount: persistedRecords.length });
  });

  const accountBillsCheckpoint = ledger.getAccountBillsCheckpoint(ACCOUNT_BILLS_STREAM);
  const accountBillsAudit = ledger.getAccountBillsCheckpointAudit(ACCOUNT_BILLS_STREAM);
  const accountBills = ledger.getAccountBills();
  if (!Array.isArray(accountBills)) fail("IMPORT_INTEGRITY_ACCOUNT_BILLS_INVALID");
  const accountBillsSummary = auditTimeline({
    streamKey: ACCOUNT_BILLS_STREAM, audit: accountBillsAudit,
    checkpoint: accountBillsCheckpoint, cursorField: "cursorBillId"
  });
  if (accountBills.length !== accountBillsSummary.rows ||
      accountBills.some(row => !row || !row.raw || row.raw.ccy !== "USDT")) {
    fail("IMPORT_INTEGRITY_ACCOUNT_BILLS_COUNT_MISMATCH");
  }
  const accountBillsStream = Object.freeze({
    ...accountBillsSummary, persistedRecordCount: accountBills.length
  });

  return Object.freeze({
    mode: "demo", readOnly: true, mutatesLedger: false,
    status: "PASS",
    pnlStreams: Object.freeze(pnlStreams),
    positionStreams: Object.freeze(positionStreams),
    accountBillsStream,
    complete: [...pnlStreams, ...positionStreams, accountBillsStream].every(stream => stream.complete),
    totalImportedPnlEvents: pnlStreams.reduce((sum, stream) => sum + stream.rows, 0),
    totalPositionRecords: positionStreams.reduce((sum, stream) => sum + stream.rows, 0),
    totalAccountBillRecords: accountBillsStream.rows
  });
}
