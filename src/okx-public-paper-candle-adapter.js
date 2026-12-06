const API_BASE = "https://www.okx.com";
const MAX_RESPONSE_BYTES = 128 * 1024;
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const ALLOWED_BARS = new Set(["1m", "3m", "5m", "15m", "30m", "1H", "2H", "4H"]);

function fail(code) { throw new Error(code); }
function positive(value, code) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) fail(code);
  return number;
}

async function readJson(fetchImpl, path, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("OKX_PAPER_CANDLE_TIMEOUT"));
      }, timeoutMs);
    });
    const response = await Promise.race([fetchImpl(API_BASE + path, {
      method: "GET", headers: { accept: "application/json" },
      redirect: "error", signal: controller.signal
    }), timeout]);
    if (!response || response.status !== 200 || response.ok !== true) fail("OKX_PAPER_CANDLE_HTTP_ERROR");
    const declared = response.headers?.get?.("content-length");
    if (declared !== null && declared !== undefined) {
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) fail("OKX_PAPER_CANDLE_TOO_LARGE");
    }
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail("OKX_PAPER_CANDLE_CONTENT_TYPE_INVALID");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_PAPER_CANDLE_TOO_LARGE");
    let payload;
    try { payload = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { fail("OKX_PAPER_CANDLE_JSON_INVALID"); }
    if (!payload || payload.code !== "0" || !Array.isArray(payload.data)) fail("OKX_PAPER_CANDLE_API_ERROR");
    return payload.data;
  } finally {
    clearTimeout(timer);
  }
}

/** Read-only public candles plus verified linear USDT contract metadata. */
export function createOkxPublicPaperCandleAdapter({
  fetchImpl = globalThis.fetch, timeoutMs = 5000, maxMarketAgeMs = 120_000
} = {}) {
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 30_000 ||
      !Number.isSafeInteger(maxMarketAgeMs) || maxMarketAgeMs < 1_000 ||
      maxMarketAgeMs > 3_600_000) fail("INVALID_OKX_PAPER_CANDLE_CONFIGURATION");

  async function getLatestConfirmedBar({
    instId, bar = "1m", maxFillQty, nowMs = Date.now(),
    maxMarketAgeMs: requestMaxMarketAgeMs = maxMarketAgeMs
  } = {}) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    if (!ALLOWED_BARS.has(bar)) fail("BAR_NOT_ALLOWED");
    const simulatedAvailableQty = positive(maxFillQty, "SIMULATED_FILL_CAP_REQUIRED");
    if (!Number.isSafeInteger(nowMs) || nowMs <= 0) fail("INVALID_PAPER_CLOCK");
    if (!Number.isSafeInteger(requestMaxMarketAgeMs) || requestMaxMarketAgeMs < 1_000 ||
        requestMaxMarketAgeMs > 21_600_000) fail("INVALID_PAPER_MARKET_AGE_LIMIT");

    const queryId = encodeURIComponent(instId);
    const [rows, instruments] = await Promise.all([
      readJson(fetchImpl, "/api/v5/market/candles?instId=" + queryId + "&bar=" + encodeURIComponent(bar) + "&limit=3", timeoutMs),
      readJson(fetchImpl, "/api/v5/public/instruments?instType=SWAP&instId=" + queryId, timeoutMs)
    ]);
    const spec = instruments.find(item => item?.instId === instId);
    const expectedBase = instId.startsWith("BTC-") ? "BTC" : "ETH";
    const contractValueBase = Number(spec?.ctVal);\n    const contractMultiplier = Number(spec?.ctMult);\n    const contractValue = contractValueBase * contractMultiplier;
    const lotSize = Number(spec?.lotSz);
    const minSize = Number(spec?.minSz);
    const priceTick = Number(spec?.tickSz);
    if (!spec || spec.instType !== "SWAP" || spec.ctType !== "linear" ||
        spec.settleCcy !== "USDT" || spec.ctValCcy !== expectedBase ||
        !Number.isFinite(contractValueBase) || contractValueBase <= 0 ||\n        !Number.isFinite(contractMultiplier) || contractMultiplier <= 0 ||\n        !Number.isFinite(contractValue) || contractValue <= 0 ||
        !Number.isFinite(lotSize) || lotSize <= 0 ||
        !Number.isFinite(minSize) || minSize <= 0 ||
        !Number.isFinite(priceTick) || priceTick <= 0 || spec.state !== "live") {
      fail("OKX_SWAP_CONTRACT_SPEC_INVALID");
    }

    const row = rows.find(item => Array.isArray(item) && item.length >= 9 && item[8] === "1");
    if (!row) fail("OKX_CONFIRMED_CANDLE_MISSING");
    const timestampMs = Number(row[0]);
    if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0 ||
        timestampMs > nowMs || nowMs - timestampMs > requestMaxMarketAgeMs) {
      fail("OKX_CONFIRMED_CANDLE_STALE");
    }
    const open = positive(row[1], "OKX_CANDLE_OHLC_INVALID");
    const high = positive(row[2], "OKX_CANDLE_OHLC_INVALID");
    const low = positive(row[3], "OKX_CANDLE_OHLC_INVALID");
    const close = positive(row[4], "OKX_CANDLE_OHLC_INVALID");
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) fail("OKX_CANDLE_OHLC_INVALID");
    const volume = Number(row[5]);
    if (!Number.isFinite(volume) || volume < 0) fail("OKX_CANDLE_VOLUME_INVALID");

    return Object.freeze({
      open, high, low, close, availableQty: simulatedAvailableQty,
      contractValue, contractValueBase, contractMultiplier, lotSize, minSize, priceTick,
      contractValueCurrency: spec.ctValCcy,
      settlementCurrency: spec.settleCcy, timestampMs, instrument: instId,
      interval: bar, source: "OKX_PUBLIC_CONFIRMED_CANDLE", authenticated: false,
      liquidityAssumption: "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY",
      exchangeVolumeContracts: volume
    });
  }
  return Object.freeze({ getLatestConfirmedBar });
}
