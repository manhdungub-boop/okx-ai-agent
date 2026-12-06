import test from "node:test";
import assert from "node:assert/strict";
import { runOkxPublicPaperCycle } from "../src/okx-public-paper-cycle.js";

const nowMs = 1_800_000_000_000;
const order = { orderId: "paper-cycle-1", instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, limitPrice: 100 };
const market = {
  open: 101, high: 103, low: 99, close: 102, availableQty: 1,
  timestampMs: nowMs - 60_000, instrument: order.instrument,
  source: "OKX_PUBLIC_CONFIRMED_CANDLE", authenticated: false,
  liquidityAssumption: "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY"
};
function makeLedger() {
  const events = [];
  return {
    events,
    getControlState: () => ({ halted: false }),
    recordFill: event => { events.push(event); return { appended: true }; }
  };
}

test("connects public confirmed candle data to the offline Paper Trading ledger only", async () => {
  const ledger = makeLedger();
  const calls = [];
  const adapter = { getLatestConfirmedBar: async args => { calls.push(args); return market; } };
  const result = await runOkxPublicPaperCycle({
    adapter, ledger, order, maxFillQty: 1, nowMs, maxMarketAgeMs: 120_000,
    feeRateBps: 5, fundingRate: 0, fundingPeriods: 0
  });
  assert.equal(result.status, "filled");
  assert.equal(ledger.events.length, 1);
  assert.equal(ledger.events[0].eventId, "paper-fill:paper-cycle-1:" + market.timestampMs);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].instId, order.instrument);
  assert.equal(calls[0].maxFillQty, 1);
});

test("rejects mismatched or unauthenticated market data before ledger writes", async () => {
  const ledger = makeLedger();
  const adapter = { getLatestConfirmedBar: async () => ({ ...market, authenticated: true }) };
  await assert.rejects(() => runOkxPublicPaperCycle({
    adapter, ledger, order, maxFillQty: 1, nowMs, feeRateBps: 5
  }), /OKX_PUBLIC_PAPER_MARKET_UNTRUSTED/);
  assert.equal(ledger.events.length, 0);
});

test("rejects unsupported instruments and never accepts missing adapters", async () => {
  const ledger = makeLedger();
  await assert.rejects(() => runOkxPublicPaperCycle({ ledger, order, maxFillQty: 1, nowMs, feeRateBps: 5 }), /OKX_PUBLIC_PAPER_ADAPTER_REQUIRED/);
  await assert.rejects(() => runOkxPublicPaperCycle({
    adapter: { getLatestConfirmedBar: async () => market }, ledger,
    order: { ...order, instrument: "DOGE-USDT-SWAP" }, maxFillQty: 1, nowMs, feeRateBps: 5
  }), /PAPER_ORDER_INSTRUMENT_NOT_ALLOWED/);
});
