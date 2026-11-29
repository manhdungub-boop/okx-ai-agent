const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const SOURCE = "OKX_DEMO_PRIVATE_REST";
function fail(code) { throw new Error(code); }

/**
 * Cursor pagination for positions-history, whose cursor is uTime (not billId).
 * OKX returns all records sharing a uTime in the same response; equal times
 * are therefore allowed within a page but the next page must be strictly older.
 */
export async function collectOkxDemoPositionHistoryPages({
  accountClient, mode, instId, limit = 100, maxPages = 10
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
  if (!accountClient || typeof accountClient.getPositionsHistory !== "function") {
    fail("POSITION_HISTORY_CLIENT_REQUIRED");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 100) fail("INVALID_HISTORY_MAX_PAGES");

  let after;
  let previousOldest;
  let complete = false;
  let pagesFetched = 0;
  const records = [];
  const seenPositionIds = new Set();

  while (pagesFetched < maxPages) {
    const response = await accountClient.getPositionsHistory({instId, after, limit});
    if (!response || response.source !== SOURCE || response.mode !== "demo" ||
        response.readOnly !== true || !Array.isArray(response.data)) {
      fail("POSITION_HISTORY_ENVELOPE_INVALID");
    }
    const page = response.data;
    if (page.length > 500) fail("POSITION_HISTORY_PAGE_TOO_LARGE");
    pagesFetched += 1;
    if (page.length === 0) {
      complete = true;
      break;
    }

    let pageOldest;
    let previousTime;
    for (const row of page) {
      if (!row || row.instType !== "SWAP" || row.instId !== instId ||
          row.mgnMode !== "isolated" || typeof row.posId !== "string" || !row.posId ||
          typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime)) {
        fail("POSITION_HISTORY_RECORD_INVALID");
      }
      const time = Number(row.uTime);
      if (!Number.isSafeInteger(time)) fail("POSITION_HISTORY_TIMESTAMP_INVALID");
      if (previousTime !== undefined && time > previousTime) fail("POSITION_HISTORY_NOT_NEWEST_FIRST");
      if (previousOldest !== undefined && time >= Number(previousOldest)) {
        fail("POSITION_HISTORY_CURSOR_DID_NOT_ADVANCE");
      }
      if (seenPositionIds.has(row.posId)) fail("POSITION_HISTORY_DUPLICATE_POSITION_ID");
      seenPositionIds.add(row.posId);
      previousTime = time;
      pageOldest = row.uTime;
    }

    if (previousOldest !== undefined && Number(pageOldest) >= Number(previousOldest)) {
      fail("POSITION_HISTORY_CURSOR_DID_NOT_ADVANCE");
    }
    records.push(...page);
    previousOldest = pageOldest;
    after = pageOldest;

    if (page.length < limit) {
      complete = true;
      break;
    }
  }

  return Object.freeze({
    mode: "demo", source: "OKX_DEMO_POSITION_HISTORY_PAGINATION",
    readOnly: true, instId, records: Object.freeze(records),
    pagesFetched, complete, nextAfter: complete ? null : after,
    oldestUpdateTime: previousOldest ?? null,
    newestUpdateTime: records[0]?.uTime ?? null
  });
}
