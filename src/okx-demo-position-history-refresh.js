const SOURCE = "OKX_DEMO_PRIVATE_REST";
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }

/**
 * Incremental refresh for an already completed retained-history baseline.
 * It scans newest-first, persists new position versions, and stops only when
 * it reaches the previous high-water uTime. Exhausting the endpoint before
 * that point is a retention gap, never a successful completion.
 */
export async function syncOkxDemoPositionsHistoryUpdates({
  mode, accountClient, ledger, instId, clock = () => Date.now(), limit = 100, maxPagesPerRun = 5
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
  if (!accountClient || typeof accountClient.getPositionsHistory !== "function" ||
      !ledger || typeof ledger.getPositionsHistoryCheckpoint !== "function" ||
      typeof ledger.getPositionsHistoryHighWater !== "function" ||
      typeof ledger.getPositionsHistoryRefreshState !== "function" ||
      typeof ledger.commitPositionsHistoryRefreshPage !== "function") {
    fail("POSITIONS_HISTORY_REFRESH_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function") fail("INVALID_POSITIONS_HISTORY_REFRESH_CLOCK");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPagesPerRun) || maxPagesPerRun < 1 || maxPagesPerRun > 100) {
    fail("INVALID_POSITIONS_HISTORY_PAGE_BUDGET");
  }

  const streamKey = "okx_demo_positions_history:" + instId;
  const baseline = ledger.getPositionsHistoryCheckpoint(streamKey);
  if (!baseline?.complete) fail("POSITIONS_HISTORY_BASELINE_INCOMPLETE");

  const hasDurableStateMachine =
    typeof ledger.getPositionsHistoryBaselineHighWater === "function" &&
    typeof ledger.beginPositionsHistoryRefresh === "function" &&
    typeof ledger.markPositionsHistoryRefreshGap === "function";
  if (!hasDurableStateMachine) {
    // Compatibility path for existing ledger adapters. The repository's
    // SqliteStrategyLedger uses the durable state machine below.
    const refreshState = ledger.getPositionsHistoryRefreshState(streamKey);
    const highWater = refreshState?.highWaterUTime ?? ledger.getPositionsHistoryHighWater(instId);
    if (typeof highWater !== "string" || !/^\d{13}$/.test(highWater)) {
      fail("POSITIONS_HISTORY_BASELINE_EMPTY");
    }
    const highWaterNumber = Number(highWater);
    let after;
    let pagesThisRun = 0, rowsSeen = 0, versionsAppended = 0, duplicates = 0;
    let reachedHighWater = false, endpointExhausted = false;
    while (pagesThisRun < maxPagesPerRun && !reachedHighWater && !endpointExhausted) {
      const response = await accountClient.getPositionsHistory({ instId, after, limit });
      if (!response || response.source !== SOURCE || response.mode !== "demo" || response.readOnly !== true ||
          !Array.isArray(response.data) || response.data.length > 500) {
        fail("POSITIONS_HISTORY_ENVELOPE_INVALID");
      }
      const rows = response.data;
      pagesThisRun++;
      if (rows.length === 0) { endpointExhausted = true; break; }
      let previousTime;
      const pageIds = new Set();
      for (const row of rows) {
        if (!row || row.instType !== "SWAP" || row.instId !== instId || row.mgnMode !== "isolated" ||
            typeof row.posId !== "string" || !row.posId || row.posId.length > 128 ||
            typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime) ||
            !Number.isSafeInteger(Number(row.uTime))) fail("POSITION_HISTORY_RECORD_INVALID");
        const timestamp = Number(row.uTime);
        if (previousTime !== undefined && timestamp > previousTime) fail("POSITION_HISTORY_NOT_NEWEST_FIRST");
        if (after !== undefined && timestamp >= Number(after)) fail("POSITION_HISTORY_CURSOR_DID_NOT_ADVANCE");
        if (pageIds.has(row.posId)) fail("POSITION_HISTORY_DUPLICATE_POSITION_ID");
        pageIds.add(row.posId);
        previousTime = timestamp;
      }
      const oldest = Number(rows[rows.length - 1].uTime);
      const relevant = rows.filter(row => Number(row.uTime) >= highWaterNumber);
      if (relevant.length) {
        const committedAt = clock();
        if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_POSITIONS_HISTORY_REFRESH_CLOCK");
        const committed = ledger.commitPositionsHistoryRefreshPage({ streamKey, records: relevant, committedAt });
        rowsSeen += relevant.length;
        versionsAppended += committed.appended;
        duplicates += committed.duplicates;
      }
      if (oldest <= highWaterNumber) reachedHighWater = true;
      if (rows.length < limit && !reachedHighWater) endpointExhausted = true;
      after = rows[rows.length - 1].uTime;
    }
    const historyGap = endpointExhausted && !reachedHighWater;
    const complete = reachedHighWater;
    return Object.freeze({
      mode: "demo", readOnly: true, orderExecution: false, streamKey,
      pagesThisRun, rowsSeen, versionsAppended, duplicates,
      priorHighWaterUTime: highWater,
      currentHighWaterUTime: ledger.getPositionsHistoryHighWater(instId),
      reachedHighWater, endpointExhausted, historyGap, complete,
      status: complete ? "REFRESHED" : historyGap ? "HISTORY_GAP" : "CONTINUATION_REQUIRED",
      continuationRequired: !reachedHighWater && !endpointExhausted
    });
  }

  if (typeof ledger.getPositionsHistoryRefreshState !== "function" ||
      typeof ledger.commitPositionsHistoryRefreshPage !== "function") {
    fail("POSITIONS_HISTORY_REFRESH_DEPENDENCIES_REQUIRED");
  }
  const prior = ledger.getPositionsHistoryRefreshState(streamKey);
  if (prior?.status === "HISTORY_GAP") fail("POSITIONS_HISTORY_REFRESH_GAP_REQUIRES_OPERATOR_RECOVERY");
  const target = prior?.status === "RUNNING"
    ? prior.targetHighWaterUTime
    : prior?.lastSuccessfulHighWaterUTime ?? ledger.getPositionsHistoryBaselineHighWater(instId);
  if (typeof target !== "string" || !/^\d{13}$/.test(target)) fail("POSITIONS_HISTORY_BASELINE_EMPTY");

  const startedAt = clock();
  if (!Number.isSafeInteger(startedAt) || startedAt < 0) fail("INVALID_POSITIONS_HISTORY_REFRESH_CLOCK");
  const cycle = ledger.beginPositionsHistoryRefresh({ streamKey, targetHighWaterUTime: target, startedAt });
  if (cycle.status !== "RUNNING" || cycle.targetHighWaterUTime !== target) {
    fail("POSITIONS_HISTORY_REFRESH_STATE_INVALID");
  }

  let after = cycle.inProgressAfterUTime ?? undefined;
  let pagesThisRun = 0, rowsSeen = 0, versionsAppended = 0, duplicates = 0;
  let reachedHighWater = false, endpointExhausted = false;
  while (pagesThisRun < maxPagesPerRun && !reachedHighWater && !endpointExhausted) {
    const response = await accountClient.getPositionsHistory({ instId, after, limit });
    if (!response || response.source !== SOURCE || response.mode !== "demo" || response.readOnly !== true ||
        !Array.isArray(response.data) || response.data.length > 500) {
      fail("POSITIONS_HISTORY_ENVELOPE_INVALID");
    }
    const rows = response.data;
    pagesThisRun++;
    if (rows.length === 0) { endpointExhausted = true; break; }
    let previousTime;
    const pageIds = new Set();
    for (const row of rows) {
      if (!row || row.instType !== "SWAP" || row.instId !== instId || row.mgnMode !== "isolated" ||
          typeof row.posId !== "string" || !row.posId || row.posId.length > 128 ||
          typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime) ||
          !Number.isSafeInteger(Number(row.uTime))) fail("POSITION_HISTORY_RECORD_INVALID");
      const timestamp = Number(row.uTime);
      if (previousTime !== undefined && timestamp > previousTime) fail("POSITION_HISTORY_NOT_NEWEST_FIRST");
      if (after !== undefined && timestamp >= Number(after)) fail("POSITION_HISTORY_CURSOR_DID_NOT_ADVANCE");
      if (pageIds.has(row.posId)) fail("POSITION_HISTORY_DUPLICATE_POSITION_ID");
      pageIds.add(row.posId);
      previousTime = timestamp;
    }
    const oldest = rows[rows.length - 1].uTime;
    const reached = Number(oldest) <= Number(target);
    const relevant = rows.filter(row => Number(row.uTime) >= Number(target));
    const committedAt = clock();
    if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_POSITIONS_HISTORY_REFRESH_CLOCK");
    const committed = ledger.commitPositionsHistoryRefreshPage({
      streamKey, records: relevant, targetHighWaterUTime: target,
      nextAfterUTime: oldest, reachedTarget: reached, committedAt
    });
    rowsSeen += relevant.length;
    versionsAppended += committed.appended;
    duplicates += committed.duplicates;
    reachedHighWater = reached;
    if (rows.length < limit && !reachedHighWater) endpointExhausted = true;
    after = oldest;
  }

  const historyGap = endpointExhausted && !reachedHighWater;
  if (historyGap) {
    const committedAt = clock();
    if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_POSITIONS_HISTORY_REFRESH_CLOCK");
    ledger.markPositionsHistoryRefreshGap({ streamKey, targetHighWaterUTime: target, committedAt });
  }
  const complete = reachedHighWater;
  const finalState = ledger.getPositionsHistoryRefreshState(streamKey);
  return Object.freeze({
    mode: "demo", readOnly: true, orderExecution: false, streamKey,
    pagesThisRun, rowsSeen, versionsAppended, duplicates,
    priorHighWaterUTime: target,
    currentHighWaterUTime: ledger.getPositionsHistoryHighWater(instId),
    reachedHighWater, endpointExhausted, historyGap, complete,
    status: complete ? "REFRESHED" : historyGap ? "HISTORY_GAP" : "CONTINUATION_REQUIRED",
    continuationRequired: !reachedHighWater && !endpointExhausted,
    refreshState: finalState
  });
}
