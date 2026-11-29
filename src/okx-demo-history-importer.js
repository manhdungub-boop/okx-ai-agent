import { collectOkxDemoHistoryPages } from "./okx-demo-history-paginator.js";
import { commitOkxDemoPnlImportPage } from "./okx-demo-pnl-normalizer.js";

const INSTRUMENTS = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];
const SOURCE = "OKX_DEMO_PRIVATE_REST";

function fail(code) { throw new Error(code); }

function streamConfig(kind) {
  if (kind === "fills") return {
    streamPrefix: "okx_demo_fills",
    fetchName: "getFillsHistory"
  };
  if (kind === "funding") return {
    streamPrefix: "okx_demo_funding",
    fetchName: "getFundingBillsHistory"
  };
  fail("INVALID_IMPORT_STREAM_KIND");
}

/**
 * Runs a bounded, resumable synchronization pass over the four independent
 * Demo PnL streams. Each fetched page and its billId cursor are committed
 * together by the SQLite ledger. This function never places or changes orders.
 */
export async function syncOkxDemoPnlHistory({
  mode, accountClient, ledger, clock = () => Date.now(),
  limit = 100, maxPagesPerStream = 2
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!accountClient || !ledger ||
      typeof ledger.getImportCheckpoint !== "function" ||
      typeof ledger.commitRealizedPnlImportPage !== "function") {
    fail("IMPORT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function") fail("INVALID_IMPORT_CLOCK");
  const committedAt = clock();
  if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_IMPORT_CLOCK");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPagesPerStream) || maxPagesPerStream < 1 || maxPagesPerStream > 20) {
    fail("INVALID_IMPORT_PAGE_BUDGET");
  }

  const results = [];
  for (const kind of ["fills", "funding"]) {
    const config = streamConfig(kind);
    const fetchPage = accountClient[config.fetchName];
    if (typeof fetchPage !== "function") fail("OKX_DEMO_HISTORY_METHOD_REQUIRED");

    for (const instId of INSTRUMENTS) {
      const streamKey = `${config.streamPrefix}:${instId}`;
      let checkpoint = ledger.getImportCheckpoint(streamKey);
      if (checkpoint?.complete) {
        results.push({ streamKey, skipped: true, reason: "ALREADY_COMPLETE" });
        continue;
      }

      let pagesThisRun = 0;
      let appendedThisRun = 0;
      let duplicatesThisRun = 0;
      while (pagesThisRun < maxPagesPerStream) {
        checkpoint = ledger.getImportCheckpoint(streamKey);
        if (checkpoint?.complete) break;
        const after = checkpoint?.cursorBillId ?? undefined;
        let taggedPage;
        const pageResult = await collectOkxDemoHistoryPages({
          instId, after, limit, maxPages: 1,
          fetchPage: async args => {
            taggedPage = await fetchPage(args);
            if (!taggedPage || taggedPage.source !== SOURCE ||
                taggedPage.mode !== "demo" || taggedPage.readOnly !== true ||
                !Array.isArray(taggedPage.data)) {
              fail("OKX_DEMO_HISTORY_ENVELOPE_INVALID");
            }
            return taggedPage.data;
          }
        });

        const rows = pageResult.records;
        const cursorBillId = pageResult.oldestBillId;
        const complete = pageResult.complete;
        const importRows = kind === "funding"
          ? rows.filter(row => row.subType === "173" || row.subType === "174")
          : rows;
        const pageEnvelope = Object.freeze({
          source: SOURCE, mode: "demo", readOnly: true, data: importRows
        });
        const committed = commitOkxDemoPnlImportPage({
          streamKey, page: pageEnvelope, ledger,
          cursorBillId, complete, committedAt: clock()
        });
        pagesThisRun += 1;
        appendedThisRun += committed.appended;
        duplicatesThisRun += committed.duplicates;
        if (complete) break;
        if (!pageResult.nextAfter) fail("IMPORT_CURSOR_MISSING");
      }

      const finalCheckpoint = ledger.getImportCheckpoint(streamKey);
      results.push(Object.freeze({
        streamKey, pagesThisRun, appendedThisRun, duplicatesThisRun,
        complete: finalCheckpoint?.complete === true,
        cursorBillId: finalCheckpoint?.cursorBillId ?? null,
        pagesCommitted: finalCheckpoint?.pagesCommitted ?? 0,
        rowsCommitted: finalCheckpoint?.rowsCommitted ?? 0
      }));
    }
  }

  return Object.freeze({
    mode: "demo", readOnly: true, orderExecution: false,
    streams: Object.freeze(results),
    complete: results.every(result => result.skipped || result.complete)
  });
}
