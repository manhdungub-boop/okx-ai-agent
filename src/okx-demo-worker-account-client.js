const API_BASE = "https://openapi.okx.com";
const MAX_RESPONSE_BYTES = 256 * 1024;
const ENDPOINTS = Object.freeze({
  balance: "/api/v5/account/balance",
  accountPositionRisk: "/api/v5/account/account-position-risk?instType=SWAP",
  accountConfig: "/api/v5/account/config",
  positions: "/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP"
});
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const CLIENT_ID = /^[A-Za-z0-9]{1,32}$/;

function fail(code) { throw new Error(code); }

async function readJsonResponse(response, acceptedErrorCodes = []) {
  if (!response || response.status !== 200 || response.ok !== true) {
    fail("OKX_DEMO_HTTP_ERROR");
  }
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) {
    fail("OKX_DEMO_CONTENT_TYPE_INVALID");
  }
  const contentLength = response.headers?.get?.("content-length");
  if (contentLength !== null && contentLength !== undefined) {
    const length = Number(contentLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) {
      fail("OKX_DEMO_RESPONSE_TOO_LARGE");
    }
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    fail("OKX_DEMO_JSON_INVALID");
  }
  if (!body || !Array.isArray(body.data)) fail("OKX_DEMO_API_ERROR");
  if (body.code !== "0") {
    if (acceptedErrorCodes.includes(body.code) && body.data.length === 0) return [];
    fail("OKX_DEMO_API_ERROR");
  }
  return body.data;
}

/**
 * Workers-compatible, Demo-only private account adapter.
 * The signer itself exposes only fixed GET paths; this client has no write API.
 */
export function createOkxDemoWorkerAccountClient({
  mode, readOnly, signer, fetchImpl = globalThis.fetch, timeoutMs = 5000
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (readOnly !== true) fail("READ_ONLY_MODE_REQUIRED");
  if (!signer || signer.mode !== "demo" || signer.readOnly !== true ||
      typeof signer.signGet !== "function" || typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_DEMO_WORKER_CLIENT_CONFIGURATION");
  }

  async function get(path, { acceptedErrorCodes = [] } = {}) {
    const headers = await signer.signGet(path);
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("OKX_DEMO_REQUEST_TIMEOUT"));
        }, timeoutMs);
      });
      // Keep the timeout active through response-body consumption and JSON parsing,
      // not merely until fetch() returns the response headers.
      const operation = (async () => {
        const response = await fetchImpl(API_BASE + path, {
          method: "GET",
          headers,
          redirect: "error",
          signal: controller.signal
        });
        return await readJsonResponse(response, acceptedErrorCodes);
      })();
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const tagged = data => Object.freeze({
    source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data
  });

  async function getPositions() {
    const data = await get(ENDPOINTS.positions);
    if (data.some(row => !row || row.instType !== "SWAP" || !ALLOWED_INSTRUMENTS.has(row.instId))) {
      fail("OKX_DEMO_POSITIONS_INVALID");
    }
    return tagged(data);
  }
  async function getPositionsHistory(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const data = await get("/api/v5/account/positions-history?instType=SWAP&instId=" + instId + "&mgnMode=isolated&limit=100");
    if (data.some(row => !row || row.instId !== instId || row.instType !== "SWAP" ||
        !["long","short"].includes(row.direction) || !["net","long","short"].includes(row.posSide) ||
        row.mgnMode !== "isolated" || typeof row.closeTotalPos !== "string" ||
        !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(row.closeTotalPos) ||
        !/^\d{13}$/.test(String(row.cTime)) || !/^\d{13}$/.test(String(row.uTime)))) {
      fail("OKX_DEMO_POSITION_HISTORY_INVALID");
    }
    return tagged(data);
  }
  async function getAccountConfig() {
    const data = await get(ENDPOINTS.accountConfig);
    if (data.length !== 1 || !data[0] || typeof data[0].acctLv !== "string" ||
        typeof data[0].posMode !== "string") fail("OKX_DEMO_ACCOUNT_CONFIG_INVALID");
    return tagged(data);
  }
  async function getLeverageInfo(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const data = await get("/api/v5/account/leverage-info?instId=" + instId + "&mgnMode=isolated");
    if (!data.length || data.some(row => !row || row.instId !== instId ||
        row.mgnMode !== "isolated" || !["long","short","net"].includes(row.posSide) ||
        typeof row.lever !== "string" || !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(row.lever))) {
      fail("OKX_DEMO_LEVERAGE_INFO_INVALID");
    }
    return tagged(data);
  }
  function validOrderTimestamps(row) {
    const createdAt=Number(row?.cTime),updatedAt=Number(row?.uTime);
    if(!/^\d+$/.test(row?.cTime||"")||!/^\d+$/.test(row?.uTime||"")||
        !Number.isSafeInteger(createdAt)||!Number.isSafeInteger(updatedAt)||updatedAt<createdAt) return false;
    if(Number(row.accFillSz)>0) {
      const fillAt=Number(row.fillTime);
      if(!/^\d+$/.test(row.fillTime||"")||!Number.isSafeInteger(fillAt)||
          fillAt<createdAt||fillAt>updatedAt) return false;
    }
    return true;
  }
  async function getOrderByClientId(instId, clOrdId) {
    if (!ALLOWED_INSTRUMENTS.has(instId) || typeof clOrdId !== "string" || !CLIENT_ID.test(clOrdId)) {
      fail("INVALID_ORDER_LOOKUP");
    }
    const data = await get("/api/v5/trade/order?instId=" + instId + "&clOrdId=" + clOrdId, { acceptedErrorCodes:["51603"] });
    if (data.length > 1 || data.some(row => !row || row.instId !== instId || row.clOrdId !== clOrdId ||
        typeof row.state !== "string" || typeof row.accFillSz !== "string" ||
        typeof row.sz !== "string" || typeof row.ordId !== "string" || !validOrderTimestamps(row))) {
      fail("OKX_DEMO_ORDER_LOOKUP_INVALID");
    }
    return tagged(data);
  }
  async function getAlgoOrderByClientId(algoClOrdId) {
    if (typeof algoClOrdId !== "string" || !CLIENT_ID.test(algoClOrdId)) fail("INVALID_ALGO_LOOKUP");
    const data = await get("/api/v5/trade/order-algo?algoClOrdId=" + algoClOrdId);
    if (data.length > 1 || data.some(row => !row || row.algoClOrdId !== algoClOrdId ||
        typeof row.state !== "string" || typeof row.instId !== "string")) {
      fail("OKX_DEMO_ALGO_LOOKUP_INVALID");
    }
    return tagged(data);
  }

  return Object.freeze({
    mode: "demo",
    readOnly: true,
    async getBalance() {
      const data = await get(ENDPOINTS.balance);
      if (data.length !== 1 || !data[0] || !Array.isArray(data[0].details)) {
        fail("OKX_DEMO_BALANCE_INVALID");
      }
      return tagged(data);
    },
    async getAccountPositionRisk() {
      const data = await get(ENDPOINTS.accountPositionRisk);
      if (data.length !== 1 || !data[0] || !Array.isArray(data[0].balData) ||
          !Array.isArray(data[0].posData) || typeof data[0].ts !== "string" ||
          !/^\d+$/.test(data[0].ts)) {
        fail("OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID");
      }
      return tagged(data);
    },
    getPositions,
    getPositionsHistory,
    getAccountConfig,
    getLeverageInfo,
    getOrderByClientId,
    getAlgoOrderByClientId
  });
}
