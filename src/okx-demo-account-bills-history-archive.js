import { createHash } from "node:crypto";

const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_ARCHIVE_ROWS = 50000;
const REQUIRED_COLUMNS = ["billId", "ts", "type", "subType", "balChg", "ccy"];
function fail(code) { throw new Error(code); }

function quarterBounds(year, quarter) {
  if (!Number.isSafeInteger(year) || year < 2021 || year > 9999 ||
      !["Q1", "Q2", "Q3", "Q4"].includes(quarter)) fail("INVALID_ARCHIVE_QUARTER");
  const month = (Number(quarter.slice(1)) - 1) * 3;
  const quarterStart = Date.UTC(year, month, 1);
  const start = Math.max(quarterStart, Date.UTC(2021, 1, 1));
  const end = Date.UTC(year, month + 3, 1);
  const now = new Date();
  const currentQuarterStart = Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1);
  if (start >= currentQuarterStart) fail("CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE");
  return { start, end };
}

function parseCsv(text) {
  if (typeof text !== "string" || !text.length) fail("ARCHIVE_CSV_EMPTY");
  const rows = [];
  let row = [], field = "", quoted = false, closedQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') { quoted = false; closedQuote = true; }
      else field += ch;
    } else if (closedQuote) {
      if (ch === ",") { row.push(field); field = ""; closedQuote = false; }
      else if (ch === "\n") {
        row.push(field); rows.push(row); row = []; field = ""; closedQuote = false;
      } else if (ch === "\r" && text[i + 1] === "\n") {
        row.push(field); rows.push(row); row = []; field = ""; closedQuote = false; i += 1;
      } else fail("ARCHIVE_CSV_QUOTE_BOUNDARY_INVALID");
    } else if (ch === '"') {
      if (field.length !== 0) fail("ARCHIVE_CSV_QUOTE_POSITION_INVALID");
      quoted = true;
    } else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field); rows.push(row); row = []; field = ""; i += 1;
    } else field += ch;
  }
  if (quoted) fail("ARCHIVE_CSV_UNCLOSED_QUOTE");
  if (field.length || row.length || closedQuote) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  while (rows.length && rows.at(-1).every(value => value === "")) rows.pop();
  if (rows.length < 1) fail("ARCHIVE_CSV_EMPTY");
  const headers = rows.shift().map(value => value.trim());
  if (new Set(headers).size !== headers.length ||
      REQUIRED_COLUMNS.some(column => !headers.includes(column))) fail("ARCHIVE_CSV_SCHEMA_INVALID");
  const records = rows.map(values => {
    if (values.length !== headers.length) fail("ARCHIVE_CSV_ROW_WIDTH_INVALID");
    return Object.fromEntries(headers.map((header, index) => [header, values[index]]));
  });
  if (records.length > MAX_ARCHIVE_ROWS) fail("ARCHIVE_ROW_COUNT_LIMIT_EXCEEDED");
  return records;
}

/**
 * Validates a decompressed OKX account-bills archive file before a caller
 * persists it. Downloading and persistence are deliberately injected so the
 * caller can enforce an explicit host allowlist and atomic, idempotent storage.
 */
export function validateOkxDemoAccountBillsArchive({
  mode, year, quarter, status, fileHref, allowedDownloadHosts,
  fileBytes, contentType, existingBillById = {}
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  const { start, end } = quarterBounds(year, quarter);
  if (status === "ongoing") return Object.freeze({
    mode: "demo", readOnly: true, state: "GENERATING",
    year, quarter, imported: false, complete: false
  });
  if (status === "failed") return Object.freeze({
    mode: "demo", readOnly: true, state: "FAILED",
    year, quarter, imported: false, complete: false
  });
  if (status !== "finished") fail("ARCHIVE_STATE_INVALID");
  if (!Array.isArray(allowedDownloadHosts) || !allowedDownloadHosts.length ||
      allowedDownloadHosts.some(host => typeof host !== "string" || !host || host !== host.toLowerCase())) {
    fail("ARCHIVE_DOWNLOAD_HOST_ALLOWLIST_REQUIRED");
  }
  let url;
  try { url = new URL(fileHref); } catch { fail("ARCHIVE_DOWNLOAD_URL_INVALID"); }
  if (url.protocol !== "https:" || url.username || url.password ||
      !allowedDownloadHosts.includes(url.hostname)) fail("ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED");
  if (!(fileBytes instanceof Uint8Array) || fileBytes.byteLength === 0 ||
      fileBytes.byteLength > MAX_ARCHIVE_BYTES) fail("ARCHIVE_FILE_SIZE_INVALID");
  if (typeof contentType !== "string" ||
      !/^(text\/csv|application\/octet-stream)(?:\s*;|$)/i.test(contentType)) {
    fail("ARCHIVE_CONTENT_TYPE_INVALID");
  }
  const csv = new TextDecoder("utf-8", { fatal: true }).decode(fileBytes);
  const records = parseCsv(csv);
  const seen = new Set();
  let previousId;
  for (const row of records) {
    if (typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId) ||
        typeof row.ts !== "string" || !/^\d{13}$/.test(row.ts) ||
        typeof row.type !== "string" || !/^\d+$/.test(row.type) ||
        typeof row.subType !== "string" || !/^\d+$/.test(row.subType) ||
        typeof row.balChg !== "string" || !row.balChg.trim() ||
        !Number.isFinite(Number(row.balChg)) || row.ccy !== "USDT") fail("ARCHIVE_BILL_RECORD_INVALID");
    const id = BigInt(row.billId);
    if (seen.has(row.billId)) fail("ARCHIVE_DUPLICATE_BILL_ID");
    if (previousId !== undefined && id >= previousId) fail("ARCHIVE_NOT_NEWEST_FIRST");
    if (existingBillById[row.billId] !== undefined &&
        JSON.stringify(existingBillById[row.billId]) !== JSON.stringify(row)) {
      fail("ARCHIVE_OVERLAP_BILL_CONFLICT");
    }
    const ts = Number(row.ts);
    if (ts < start || ts >= end) fail("ARCHIVE_BILL_OUTSIDE_QUARTER");
    seen.add(row.billId);
    previousId = id;
  }
  const sha256 = createHash("sha256").update(fileBytes).digest("hex");
  const novelRecords = records.filter(row => existingBillById[row.billId] === undefined);
  return Object.freeze({
    mode: "demo", readOnly: true, state: "VALIDATED",
    year, quarter, historyScope: "OKX_UNIFIED_ACCOUNT_BILLS_ARCHIVE_QUARTER",
    completeMeans: "FILE_VALIDATED_FOR_REQUESTED_QUARTER_ONLY",
    rowCount: records.length, novelRowCount: novelRecords.length,
    duplicateOverlapCount: records.length - novelRecords.length,
    sha256, records: Object.freeze(records.map(row => Object.freeze(row))),
    novelRecords: Object.freeze(novelRecords.map(row => Object.freeze(row))),
    imported: false, complete: false, riskEngineEligible: false
  });
}
