import test from "node:test";
import assert from "node:assert/strict";
import { createOkxPublicPaperCandleAdapter } from "../src/okx-public-paper-candle-adapter.js";

const nowMs = 1_800_000_000_000;
const instId = "BTC-USDT-SWAP";
const candle = [String(nowMs - 60_000), "60000", "60500", "59900", "60300", "12.5", "750000", "750000", "1"];
const spec = { instId, instType: "SWAP", ctType: "linear", settleCcy: "USDT", ctValCcy: "BTC", ctVal: "0.01", ctMult: "1", lotSz: "0.01", minSz: "0.01", tickSz: "0.1", state: "live" };
const fetchFor = (data, opts) => async (url, options) => {
  if (url.includes("/market/candles")) return response(data, opts);
  if (url.includes("/public/instruments")) return response([spec], opts);
  throw new Error("UNEXPECTED_OKX_PUBLIC_PATH");
};
function response(data, { status = 200, code = "0", contentType = "application/json" } = {}) {
  return new Response(JSON.stringify({ code, msg: "", data }), {
    status, headers: { "content-type": contentType }
  });
}

test("maps only a confirmed public OKX candle into the Paper Trading bar shape", async () => {
  const calls = [];
  const adapter = createOkxPublicPaperCandleAdapter({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return url.includes("/market/candles") ? response([candle]) : response([spec]);
  }});
  const bar = await adapter.getLatestConfirmedBar({ instId, maxFillQty: 0.02, nowMs });
  assert.deepEqual(
    { open: bar.open, high: bar.high, low: bar.low, close: bar.close, availableQty: bar.availableQty, timestampMs: bar.timestampMs, contractValue: bar.contractValue, contractValueCurrency: bar.contractValueCurrency, settlementCurrency: bar.settlementCurrency, lotSize: bar.lotSize, minSize: bar.minSize, priceTick: bar.priceTick },
    { open: 60000, high: 60500, low: 59900, close: 60300, availableQty: 0.02, timestampMs: nowMs - 60_000, contractValue: 0.01, contractValueCurrency: "BTC", settlementCurrency: "USDT", lotSize: 0.01, minSize: 0.01, priceTick: 0.1 }
  );
  assert.equal(bar.source, "OKX_PUBLIC_CONFIRMED_CANDLE");
  assert.equal(bar.authenticated, false);
  assert.equal(bar.liquidityAssumption, "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY");
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0].url).origin, "https://www.okx.com");
  assert.ok(calls.some(call => call.url.includes("/public/instruments")));
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal("authorization" in calls[0].options.headers, false);
});

test("requires explicit simulated fill cap and rejects unsupported instruments or intervals", async () => {
  const adapter = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([candle]) : response([spec]) });
  await assert.rejects(() => adapter.getLatestConfirmedBar({ instId, nowMs }), /SIMULATED_FILL_CAP_REQUIRED/);
  await assert.rejects(() => adapter.getLatestConfirmedBar({ instId: "DOGE-USDT-SWAP", maxFillQty: 1, nowMs }), /INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(() => adapter.getLatestConfirmedBar({ instId, bar: "1D", maxFillQty: 1, nowMs }), /BAR_NOT_ALLOWED/);
});

test("rejects unconfirmed, stale, future-dated and malformed candles", async () => {
  const unconfirmed = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([[...candle.slice(0, 8), "0"]]) : response([spec]) });
  await assert.rejects(() => unconfirmed.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_CONFIRMED_CANDLE_MISSING/);
  const stale = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([[String(nowMs - 300_000), ...candle.slice(1)]]) : response([spec]) });
  await assert.rejects(() => stale.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_CONFIRMED_CANDLE_STALE/);
  const malformed = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([[...candle.slice(0, 2), "59000", ...candle.slice(3)]]) : response([spec]) });
  await assert.rejects(() => malformed.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_CANDLE_OHLC_INVALID/);
});

test("rejects API errors, unexpected content types and HTTP failures", async () => {
  const apiError = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([], { code: "50000" }) : response([spec]) });
  await assert.rejects(() => apiError.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_PAPER_CANDLE_API_ERROR/);
  const badType = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([candle], { contentType: "text/html" }) : response([spec]) });
  await assert.rejects(() => badType.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_PAPER_CANDLE_CONTENT_TYPE_INVALID/);
  const badHttp = createOkxPublicPaperCandleAdapter({ fetchImpl: async url => url.includes("/market/candles") ? response([candle], { status: 503 }) : response([spec]) });
  await assert.rejects(() => badHttp.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }), /OKX_PAPER_CANDLE_HTTP_ERROR/);
});

test("rejects inverse, inactive, wrong-settlement and invalid contract metadata", async () => {
  for (const invalid of [
    { ...spec, ctType: "inverse" },
    { ...spec, state: "suspend" },
    { ...spec, settleCcy: "BTC" },
    { ...spec, ctVal: "0" },
    { ...spec, ctMult: "0" },
    { ...spec, ctValCcy: "USDT" },
    { ...spec, lotSz: "0" },
    { ...spec, minSz: "-1" },
    { ...spec, tickSz: "0" }
  ]) {
    const adapter = createOkxPublicPaperCandleAdapter({
      fetchImpl: async url => url.includes("/market/candles") ? response([candle]) : response([invalid])
    });
    await assert.rejects(
      () => adapter.getLatestConfirmedBar({ instId, maxFillQty: 1, nowMs }),
      /OKX_SWAP_CONTRACT_SPEC_INVALID/
    );
  }
});


test("uses instrument-specific ETH contract face value and exchange increments", async () => {
  const ethSpec = {
    instId: "ETH-USDT-SWAP", instType: "SWAP", ctType: "linear",
    settleCcy: "USDT", ctValCcy: "ETH", ctVal: "0.1", ctMult: "1",
    lotSz: "0.01", minSz: "0.01", tickSz: "0.01", state: "live"
  };
  const adapter = createOkxPublicPaperCandleAdapter({
    fetchImpl: async url => url.includes("/market/candles")
      ? response([candle]) : response([ethSpec])
  });
  const bar = await adapter.getLatestConfirmedBar({
    instId: "ETH-USDT-SWAP", maxFillQty: 0.01, nowMs
  });
  assert.equal(bar.contractValue, 0.1);
  assert.equal(bar.contractValueBase, 0.1);
  assert.equal(bar.contractMultiplier, 1);
  assert.equal(bar.contractValueCurrency, "ETH");
  assert.equal(bar.lotSize, 0.01);
  assert.equal(bar.minSize, 0.01);
  assert.equal(bar.priceTick, 0.01);
});
