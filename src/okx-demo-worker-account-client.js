const API_BASE = "https://openapi.okx.com";
const MAX_RESPONSE_BYTES = 256 * 1024;
const ENDPOINTS = Object.freeze({
  balance: "/api/v5/account/balance",
  accountPositionRisk: "/api/v5/account/account-position-risk?instType=SWAP"
});

function fail(code) { throw new Error(code); }

async function readJsonResponse(response) {
  if (!response || response.status !== 200 || response.ok !== true) {
    fail("OKX_DEMO_HTTP_ERROR");
  }
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\\/(?:[a-z0-9.+-]+\\+)?json(?:\\s*;|$)/i.test(contentType)) {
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
  if (!body || body.code !== "0" || !Array.isArray(body.data)) {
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

  async function get(path) {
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
        return await readJsonResponse(response);
      })();
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const tagged = data => Object.freeze({
    source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data
  });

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
          !/^\\d+$/.test(data[0].ts)) {
        fail("OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID");
      }
      return tagged(data);
    }
  });
}
