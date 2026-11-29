/**
 * Bounded pagination for all USDT account bills. No instrument/type filter is
 * applied by the caller, so transfers and account-level balance changes remain
 * visible. Cursor semantics follow OKX bills-archive: after = older bill IDs.
 */
export async function collectOkxDemoAccountBillsPages({
  accountClient, mode, after, begin, end, limit = 100, maxPages = 10
} = {}) {
  if (mode !== "demo") throw new Error("DEMO_MODE_REQUIRED");
  if (!accountClient || typeof accountClient.getAccountBillsHistory !== "function") {
    throw new Error("ACCOUNT_BILLS_CLIENT_REQUIRED");
  }
  if (after !== undefined && (typeof after !== "string" || !/^\d{1,24}$/.test(after))) {
    throw new Error("INVALID_HISTORY_CURSOR");
  }
  for (const time of [begin, end]) {
    if (time !== undefined && (typeof time !== "string" || !/^\d{13}$/.test(time))) {
      throw new Error("INVALID_HISTORY_TIME");
    }
  }
  if (begin !== undefined && end !== undefined && Number(begin) > Number(end)) {
    throw new Error("INVALID_HISTORY_RANGE");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("INVALID_HISTORY_LIMIT");
  }
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    throw new Error("INVALID_HISTORY_MAX_PAGES");
  }

  let cursor = after;
  let previousOldest;
  let pagesFetched = 0;
  let complete = false;
  const records = [];
  const seen = new Set();

  while (pagesFetched < maxPages) {
    const response = await accountClient.getAccountBillsHistory({
      after: cursor, begin, end, limit
    });
    if (!response || response.source !== "OKX_DEMO_PRIVATE_REST" ||
        response.mode !== "demo" || response.readOnly !== true ||
        !Array.isArray(response.data) || response.data.length > limit) {
      throw new Error("ACCOUNT_BILLS_ENVELOPE_INVALID");
    }
    const page = response.data;
    pagesFetched += 1;
    if (page.length === 0) {
      complete = true;
      break;
    }

    let pageOldest;
    let previousId;
    for (const row of page) {
      if (!row || row.ccy !== "USDT" ||
          typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
          typeof row.ts !== "string" || !/^\d{13}$/.test(row.ts) ||
          typeof row.type !== "string" || !/^\d+$/.test(row.type) ||
          typeof row.subType !== "string" || !/^\d+$/.test(row.subType) ||
          typeof row.balChg !== "string" || !row.balChg.trim() ||
          !Number.isFinite(Number(row.balChg))) {
        throw new Error("ACCOUNT_BILL_RECORD_INVALID");
      }
      const id = BigInt(row.billId);
      if (seen.has(row.billId)) throw new Error("ACCOUNT_BILLS_DUPLICATE_BILL");
      if (previousId !== undefined && id >= previousId) {
        throw new Error("ACCOUNT_BILLS_NOT_NEWEST_FIRST");
      }
      if (previousOldest !== undefined && id >= BigInt(previousOldest)) {
        throw new Error("ACCOUNT_BILLS_CURSOR_DID_NOT_ADVANCE");
      }
      previousId = id;
      pageOldest = row.billId;
      seen.add(row.billId);
    }

    records.push(...page);
    previousOldest = pageOldest;
    cursor = pageOldest;
    if (page.length < limit) {
      complete = true;
      break;
    }
  }

  return Object.freeze({
    mode: "demo", source: "OKX_DEMO_ACCOUNT_BILLS_PAGINATION",
    readOnly: true, currency: "USDT", records: Object.freeze(records),
    pagesFetched, complete, nextAfter: complete ? null : cursor,
    oldestBillId: previousOldest ?? null,
    newestBillId: records[0]?.billId ?? null
  });
}
