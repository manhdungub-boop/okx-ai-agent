import { createHmac } from "node:crypto";

const API_BASE = "https://www.okx.com";
const DEMO_HEADER = "1";
const ALLOWED_INSTRUMENTS = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];
const MAX_RESPONSE_BYTES = 256 * 1024;

function fail(code) { throw new Error(code); }

function makeTimestamp(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) fail("INVALID_CLOCK");
  return date.toISOString();
}

function sign(secretKey, timestamp, requestPath) {
  return createHmac("sha256", secretKey)
    .update(timestamp + "GET" + requestPath)
    .digest("base64");
}

async function requestJson({ fetchImpl, timeoutMs, apiKey, secretKey, passphrase, clock }, path) {
  const timestamp = makeTimestamp(clock);
  const signature = sign(secretKey, timestamp, path);
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("OKX_DEMO_REQUEST_TIMEOUT"));
      }, timeoutMs);
    });
    const response = await Promise.race([
      fetchImpl(API_BASE + path, {
        method: "GET",
        headers: {
          accept: "application/json",
          "OK-ACCESS-KEY": apiKey,
          "OK-ACCESS-SIGN": signature,
          "OK-ACCESS-TIMESTAMP": timestamp,
          "OK-ACCESS-PASSPHRASE": passphrase,
          "x-simulated-trading": DEMO_HEADER
        },
        redirect: "error",
        signal: controller.signal
      }),
      timeout
    ]);
    if (!response || response.status !== 200 || response.ok !== true) fail("OKX_DEMO_HTTP_ERROR");
    const declared = response.headers?.get?.("content-length");
    if (declared !== null && declared !== undefined) {
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
    }
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail("OKX_DEMO_CONTENT_TYPE_INVALID");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_RESPONSE_BYTES) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
    let body;
    try { body = JSON.parse(bytes.toString("utf8")); }
    catch { fail("OKX_DEMO_JSON_INVALID"); }
    if (!body || body.code !== "0" || !Array.isArray(body.data)) fail("OKX_DEMO_API_ERROR");
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read-only OKX Demo account adapter.
 * The fixed GET-only endpoint set deliberately contains no order or withdrawal routes.
 * Credentials must be supplied by a secret manager/environment, never by request payloads.
 */
export function createOkxDemoReadOnlyAccountClient({
  mode,
  apiKey,
  secretKey,
  passphrase,
  fetchImpl = globalThis.fetch,
  clock = () => new Date(),
  timeoutMs = 5000
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (typeof apiKey !== "string" || !apiKey.trim() ||
      typeof secretKey !== "string" || !secretKey.trim() ||
      typeof passphrase !== "string" || !passphrase.trim()) fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  if (typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_DEMO_CLIENT_CONFIGURATION");
  }

  async function getBalance() {
    const data = await requestJson({
      fetchImpl, timeoutMs, apiKey, secretKey, passphrase, clock
    }, "/api/v5/account/balance");
    if (data.length !== 1 || !data[0] || !Array.isArray(data[0].details)) fail("OKX_DEMO_BALANCE_INVALID");
    return Object.freeze({ source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data });
  }

  async function getPositions() {
    const query = new URLSearchParams({
      instType: "SWAP",
      instId: ALLOWED_INSTRUMENTS.join(",")
    });
    const data = await requestJson({
      fetchImpl, timeoutMs, apiKey, secretKey, passphrase, clock
    }, "/api/v5/account/positions?" + query.toString());
    if (!Array.isArray(data) || data.some(row => !row || !ALLOWED_INSTRUMENTS.includes(row.instId))) {
      fail("OKX_DEMO_POSITIONS_INVALID");
    }
    return Object.freeze({ source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data });
  }

  async function getAccountConfig() {
    const data = await requestJson({
      fetchImpl, timeoutMs, apiKey, secretKey, passphrase, clock
    }, "/api/v5/account/config");
    if (data.length !== 1 || !data[0]) fail("OKX_DEMO_ACCOUNT_CONFIG_INVALID");
    return Object.freeze({ source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data });
  }

  return Object.freeze({ getBalance, getPositions, getAccountConfig });
}
