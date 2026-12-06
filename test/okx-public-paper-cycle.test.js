import test from "node:test";
import assert from "node:assert/strict";
import { runOkxPublicPaperCycle } from "../src/okx-public-paper-cycle.js";

const nowMs = 1_800_000_000_000;
const order = { orderId: "paper-cycle-1", instrument: "BTC-USDT-SWAP", side: "buy", quantity: 1, limitPrice: 100 };
const market = {
  open: 101, high: 103, low: 99, close: 102, availableQty: 1,
  timestampMs: nowMs - 60_000, instrument: order.instrument, contractValue: 1,
  contractValueCurrency: "BTC", settlementCurrency: "USDT", lotSize: 0.01, minSize: 0.01, priceTick: 0.1,
  source: "OKX_PUBLIC_CONFIRMED_CANDLE", authenticated: false,
  liquidityAssumption: "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY"
};
function makeLedger({ halted = false } = {}) {
  const events = [];
  return {
    events,
    getControlState: () => ({ halted }),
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
  assert.equal(ledger.events[0].contractValue, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].instId, order.instrument);
  assert.equal(calls[0].maxFillQty, 1);
});

test("rejects mismatched or authenticated market data before ledger writes", async () => {
  const ledger = makeLedger();
  const adapter = { getLatestConfirmedBar: async () => ({ ...market, authenticated: true }) };
  await assert.rejects(() => runOkxPublicPaperCycle({
    adapter, ledger, order, maxFillQty: 1, nowMs, feeRateBps: 5
  }), /OKX_PUBLIC_PAPER_MARKET_OR_ORDER_RULES_INVALID/);
  assert.equal(ledger.events.length, 0);
});

test("rejects unsupported instruments and missing adapters before any fetch", async () => {
  const ledger = makeLedger();
  let fetches = 0;
  const adapter = { getLatestConfirmedBar: async () => { fetches++; return market; } };
  await assert.rejects(() => runOkxPublicPaperCycle({ ledger, order, maxFillQty: 1, nowMs, feeRateBps: 5 }), /OKX_PUBLIC_PAPER_ADAPTER_REQUIRED/);
  await assert.rejects(() => runOkxPublicPaperCycle({
    adapter, ledger, order: { ...order, instrument: "DOGE-USDT-SWAP" },
    maxFillQty: 1, nowMs, feeRateBps: 5
  }), /PAPER_ORDER_INVALID/);
  assert.equal(fetches, 0);
});

test("rejects invalid simulation assumptions before fetching public market data", async () => {
  const ledger = makeLedger();
  let fetches = 0;
  const adapter = { getLatestConfirmedBar: async () => { fetches++; return market; } };
  await assert.rejects(() => runOkxPublicPaperCycle({
    adapter, ledger, order, maxFillQty: 1, nowMs, feeRateBps: -1
  }), /INVALID_OKX_PUBLIC_PAPER_CYCLE_POLICY/);
  await assert.rejects(() => runOkxPublicPaperCycle({
    adapter, ledger, order, maxFillQty: 0, nowMs, feeRateBps: 5
  }), /INVALID_OKX_PUBLIC_PAPER_CYCLE_POLICY/);
  assert.equal(fetches, 0);
});

test("kill switch stops the cycle before fetching public market data", async () => {
  const ledger = makeLedger({ halted: true });
  let fetches = 0;
  const adapter = { getLatestConfirmedBar: async () => { fetches++; return market; } };
  const result = await runOkxPublicPaperCycle({
    adapter, ledger, order, maxFillQty: 1, nowMs, feeRateBps: 5
  });
  assert.equal(result.code, "PAPER_KILL_SWITCH_ACTIVE");
  assert.equal(result.execution, null);
  assert.equal(ledger.events.length, 0);
  assert.equal(fetches, 0);
});

test("rejects paper orders that violate OKX lot size, minimum size or tick size", async () => {
  const ledger = makeLedger();
  const adapter = { getLatestConfirmedBar: async () => market };
  for (const invalidOrder of [
    { ...order, quantity: 1.005 },
    { ...order, quantity: 0.001 },
    { ...order, limitPrice: 100.05 },
    { ...order, limitPrice: 100.001 }
  ]) {
    await assert.rejects(() => runOkxPublicPaperCycle({
      adapter, ledger, order: invalidOrder, maxFillQty: 1, nowMs,
      feeRateBps: 5
    }), /OKX_PUBLIC_PAPER_MARKET_OR_ORDER_RULES_INVALID/);
  }
  assert.equal(ledger.events.length, 0);
});
