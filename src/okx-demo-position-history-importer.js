const SOURCE = "OKX_DEMO_PRIVATE_REST";
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }

/**
 * Bounded, resumable importer for OKX positions-history.
 * Each page and its uTime checkpoint commit atomically in SQLite.
 * This feed is retained as audit data and is never converted to PnL events.
 */
export async function syncOkxDemoPositionsHistory({
  mode, accountClient, ledger, instId, clock = () => Date.now(),
  limit = 100, maxPagesPerRun = 5
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
  if (!accountClient || typeof accountClient.getPositionsHistory !== "function" ||
      !ledger || typeof ledger.getPositionsHistoryCheckpoint !== "function" ||
      typeof ledger.commitPositionsHistoryImportPage !== "function") {
    fail("POSITIONS_HISTORY_IMPORT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function") fail("INVALID_POSITIONS_HISTORY_IMPORT_CLOCK");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPagesPerRun) || maxPagesPerRun < 1 || maxPagesPerRun > 100) {
    fail("INVALID_POSITIONS_HISTORY_PAGE_BUDGET");
  }

  const streamKey = "okx_demo_positions_history:" + instId;
  let checkpoint = ledger.getPositionsHistoryCheckpoint(streamKey);
  if (checkpoint?.complete) {
    return Object.freeze({
      mode: "demo", readOnly: true, orderExecution: false, streamKey,
      skipped: true, reason: "ALREADY_COMPLETE", complete: true,
      pagesThisRun: 0, rowsThisRun: 0, cursorUTime: checkpoint.cursorUTime
    });
  }

  let pagesThisRun = 0;
  let rowsThisRun = 0;
  while (pagesThisRun < maxPagesPerRun) {
    checkpoint = ledger.getPositionsHistoryCheckpoint(streamKey);
    if (checkpoint?.complete) break;
    const after = checkpoint?.cursorUTime ?? undefined;
    const response = await accountClient.getPositionsHistory({ instId, after, limit });
    if (!response || response.source !== SOURCE || response.mode !== "demo" ||
        response.readOnly !== true || !Array.isArray(response.data) ||
        response.data.length > limit) fail("POSITIONS_HISTORY_ENVELOPE_INVALID");

    const rows = response.data;
    let previousTime;
    const pageIds = new Set();
    for (const row of rows) {
      if (!row || row.instType !== "SWAP" || row.instId !== instId ||
          row.mgnMode !== "isolated" || typeof row.posId !== "string" || !row.posId ||
          typeof row.uTime !== "string" || !/^\\d{13}$/.test(row.uTime) ||
          !Number.isSafeInteger(Number(row.uTime))) fail("POSITION_HISTORY_RECORD_INVALID");
      const time = Number(row.uTime);
      if (previousTime !== undefined && time > previousTime) fail("POSITION_HISTORY_NOT_NEWEST_FIRST");
      if (after !== undefined && time >= Number(after)) fail("POSITION_HISTORY_CURSOR_DID_NOT_ADVANCE");
      if (pageIds.has(row.posId)) fail("POSITION_HISTORY_DUPLICATE_POSITION_ID");
      pageIds.add(row.posId);
      previousTime = time;
    }

    const cursorUTime = rows.length ? rows[rows.length - 1].uTime : (checkpoint?.cursorUTime ?? null);
    const complete = rows.length < limit;
    const committedAt = clock();
    if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_POSITIONS_HISTORY_IMPORT_CLOCK");
    const committed = ledger.commitPositionsHistoryImportPage({
      streamKey, records: rows, cursorUTime, complete, committedAt
    });
    pagesThisRun += 1;
    rowsThisRun += committed.appended;
    if (complete) break;
  }

  const finalCheckpoint = ledger.getPositionsHistoryCheckpoint(streamKey);
  return Object.freeze({
    mode: "demo", readOnly: true, orderExecution: false, streamKey,
    skipped: false, pagesThisRun, rowsThisRun,
    complete: finalCheckpoint?.complete === true,
    cursorUTime: finalCheckpoint?.cursorUTime ?? null,
    pagesCommitted: finalCheckpoint?.pagesCommitted ?? 0,
    rowsCommitted: finalCheckpoint?.rowsCommitted ?? 0
  });
}
