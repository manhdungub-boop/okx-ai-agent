const API_BASE = "https://openapi.okx.com";
const DEMO_HEADER = "1";
const MAX_RESPONSE_BYTES = 256 * 1024;
const ALLOWED_METHOD_PATH = new Set([
  "POST /api/v5/account/bills-history-archive",
  "GET /api/v5/account/bills-history-archive"
]);
function fail(code) { throw new Error(code); }
function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function validateTarget({ year, quarter, type } = {}, now) {
  if (!Number.isSafeInteger(year) || year < 2021 || year > 9999 ||
      !["Q1","Q2","Q3","Q4"].includes(quarter) ||
      (type !== undefined && (typeof type !== "string" || !/^\\d+(?:,\\d+)*$/.test(type)))) {
    fail("INVALID_ARCHIVE_QUARTER");
  }
  const month = (Number(quarter.slice(1)) - 1) * 3;
  const start = Math.max(Date.UTC(year, month, 1), Date.UTC(2021, 1, 1));
  const currentQuarterStart = Date.UTC(new Date(now).getUTCFullYear(),
    Math.floor(new Date(now).getUTCMonth() / 3) * 3, 1);
  if (start >= currentQuarterStart) fail("CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE");
}
export function createOkxDemoAccountBillsArchiveWorkerClient({
  mode, apiKey, secretKey, passphrase, cryptoProvider = globalThis.crypto,
  fetchImpl = globalThis.fetch, clock = () => Date.now(), timeoutMs = 5000
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  for (const value of [apiKey, secretKey, passphrase]) {
    if (typeof value !== "string" || !value.trim()) fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof cryptoProvider.subtle.digest !== "function" ||
      typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000 ||
      typeof btoa !== "function") fail("INVALID_ARCHIVE_WORKER_CLIENT_CONFIGURATION");

  async function sign(method, path, bodyText = "") {
    const basePath = path.split("?")[0];
    if (!ALLOWED_METHOD_PATH.has(method + " " + basePath) ||
        (method === "POST" && path !== basePath)) fail("OKX_DEMO_ARCHIVE_PATH_NOT_ALLOWED");
    if (method === "GET") {
      const params = new URLSearchParams(path.split("?")[1] ?? "");
      const keys = [...params.keys()];
      if (!path.includes("?") || keys.some(key => !["year", "quarter", "type"].includes(key)) ||
          new Set(keys).size !== keys.length || !params.get("year") || !params.get("quarter")) {
        fail("OKX_DEMO_ARCHIVE_QUERY_INVALID");
      }
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    const timestamp = new Date(now).toISOString();
    const key = await cryptoProvider.subtle.importKey("raw", new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await cryptoProvider.subtle.sign("HMAC", key,
      new TextEncoder().encode(timestamp + method + path + bodyText));
    return {
      "OK-ACCESS-KEY": apiKey,
      "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
      "OK-ACCESS-TIMESTAMP": timestamp,
      "OK-ACCESS-PASSPHRASE": passphrase,
      "x-simulated-trading": DEMO_HEADER,
      accept: "application/json",
      ...(bodyText ? { "content-type": "application/json" } : {})
    };
  }

  async function request(method, path, body) {
    const bodyText = body === undefined ? "" : JSON.stringify(body);
    const headers = await sign(method, path, bodyText);
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("OKX_DEMO_REQUEST_TIMEOUT")); }, timeoutMs);
      });
      const operation = (async () => {
        const response = await fetchImpl(API_BASE + path, {
          method, headers, redirect: "error", signal: controller.signal,
          ...(body === undefined ? {} : { body: bodyText })
        });
        if (!response || response.status !== 200 || response.ok !== true) fail("OKX_DEMO_HTTP_ERROR");
        const contentType = response.headers?.get?.("content-type") ?? "";
        if (!/^application\\/(?:[a-z0-9.+-]+\\+)?json(?:\\s*;|$)/i.test(contentType)) fail("OKX_DEMO_CONTENT_TYPE_INVALID");
        const length = response.headers?.get?.("content-length");
        if (length != null && (!/^\\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
        let payload;
        try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch { fail("OKX_DEMO_JSON_INVALID"); }
        if (!payload || payload.code !== "0" || !Array.isArray(payload.data)) fail("OKX_DEMO_API_ERROR");
        return Object.freeze({ source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data: payload.data });
      })();
      return await Promise.race([operation, timeout]);
    } finally { clearTimeout(timer); }
  }

  async function requestAccountBillsHistoryArchive({ year, quarter, type } = {}) {
    const now = clock();
    validateTarget({ year, quarter, type }, now);
    const body = { year: String(year), quarter, ...(type === undefined ? {} : { type }) };
    const result = await request("POST", "/api/v5/account/bills-history-archive", body);
    if (result.data.length !== 1 || !result.data[0] ||
        !["true", "false"].includes(result.data[0].result) ||
        typeof result.data[0].ts !== "string" || !/^\\d{13}$/.test(result.data[0].ts)) {
      fail("OKX_DEMO_ARCHIVE_REQUEST_INVALID");
    }
    return result;
  }

  async function getAccountBillsHistoryArchive({ year, quarter, type } = {}) {
    validateTarget({ year, quarter, type }, clock());
    const params = new URLSearchParams({ year: String(year), quarter });
    if (type !== undefined) params.set("type", type);
    const path = "/api/v5/account/bills-history-archive?" + params.toString();
    const result = await request("GET", path, undefined);
    if (result.data.length !== 1 || !result.data[0] ||
        !["finished", "ongoing", "failed"].includes(result.data[0].state) ||
        (result.data[0].state === "finished" &&
          (typeof result.data[0].fileHref !== "string" || !result.data[0].fileHref))) {
      fail("OKX_DEMO_ARCHIVE_STATUS_INVALID");
    }
    return result;
  }

  return Object.freeze({ mode: "demo", readOnly: true,
    requestAccountBillsHistoryArchive, getAccountBillsHistoryArchive });
}
