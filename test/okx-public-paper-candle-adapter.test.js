import test from "node:test";
import assert from "node:assert/strict";
import { createOkxPublicPaperCandleAdapter } from "../src/okx-public-paper-candle-adapter.js";

const nowMs = 1_800_000_000_000;
const instId = "BTC-USDT-SWAP";
const candle = [String(nowMs - 60_000), "60000", "60500", "59900", "60300", "12.5", "750000", "750000", "1"];
function response(data, { status = 200, code = "0", contentType = "application/json" } = {}) {
  return new Response(JSON.stringify({ code, msg: "", data }), {
    status, headers: { "content-type": contentType }
  });
}

test("maps only a confirmed public OKX candle into the Paper Trading bar shape", async () => {
  const calls = [];
  const adapter = createOkxPublicPaperCandleAdapter({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return response([candle]);
  }});
  const bar = await adapter.getLatestConfirmedBar({ instId, maxFillQty: 0.02, nowMs });
  assert.deepEqual(
    { open: bar.open, high: bar.high, low: bar.low, close: bar.close, availableQty: bar.availableQty, timestampMs: bar.timestampMs },
    { open: 60000, high: 60500, low: 59900, close: 60300, availableQty: 0.02, timestampMs: nowMs - 60_000 }
  );
  assert.equal(bar.source, "OKX_PUBLIC_CONFIRMED_CANDLE");
  assert.equal(bar.authenticated, false);
  assert.equal(bar.liquidityAssumption, "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY");
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).origin, "https://www.okx.com");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal("authorization" in calls[0].options.headers, false);
});

test("requires explicit simulated fill cap and rejects unsupported instruments or intervals", async () => {
  const adapter = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([candle]) });
  await assert.rejects(() => adapter.getLatestConfirmedBar({ instId, nowMs }), /SIMULATED_FILL_CAP_REQUIRED/);
  await assert.rejects(() => adapter.getLatestConfirmedBar({ instId: "DOGE-USDT-SWAP", maxFillQty: 1, nowMs }), /INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(() => adapter.getLatestConfirmedBar({ instId, bar: "1D", maxFillQty: 1, nowMs }), /BAR_NOT_ALLOWED/);
});

test("rejects unconfirmed, stale, future-dated and malformed candles", async () => {
  const unconfirmed = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([[...candle.slice(0, 8), "0"]]) });
  await assert.rejects(() => unconfirmed.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_CONFIRMED_CANDLE_MISSING/);
  const stale = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([[String(nowMs - 300_000), ...candle.slice(1)]]) });
  await assert.rejects(() => stale.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_CONFIRMED_CANDLE_STALE/);
  const malformed = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([[...candle.slice(0, 2), "59000", ...candle.slice(3)]]) });
  await assert.rejects(() => malformed.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_CANDLE_OHLC_INVALID/);
});

test("rejects API errors, unexpected content types and HTTP failures", async () => {
  const apiError = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([], { code: "50000" }) });
  await assert.rejects(() => apiError.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_PAPER_CANDLE_API_ERROR/);
  const badType = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([candle], { contentType: "text/html" }) });
  await assert.rejects(() => badType.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_PAPER_CANDLE_CONTENT_TYPE_INVALID/);
  const badHttp = createOkxPublicPaperCandleAdapter({ fetchImpl: async () => response([candle], { status: 503 }) });
  await assert.rejects(() => badHttp.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_PAPER_CANDLE_HTTP_ERROR/);
});
