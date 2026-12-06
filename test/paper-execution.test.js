import test from "node:test";
import assert from "node:assert/strict";
import { simulatePaperLimitOrder } from "../src/paper-execution.js";

const nowMs = 1_800_000_000_000;
const order = (overrides = {}) => ({
  orderId: "paper-001", instrument: "BTC-USDT-SWAP", side: "buy",
  quantity: 2, limitPrice: 100, ...overrides
});
const market = (overrides = {}) => ({
  open: 101, high: 103, low: 99, close: 102,
  availableQty: 2, contractValue: 1, timestampMs: nowMs - 1_000, ...overrides
});
const run = (overrides = {}) => simulatePaperLimitOrder({
  order: order(), market: market(), feeRateBps: 5,
  fundingRate: 0.0001, fundingPeriods: 2, nowMs, ...overrides
});

test("simulates a complete limit fill and explicit costs", () => {
  const result = run();
  assert.equal(result.status, "filled");
  assert.equal(result.filledQty, 2);
  assert.equal(result.averageFillPrice, 100);
  assert.equal(result.fees, 0.1);
  assert.equal(result.funding, 0.04);
  assert.equal(result.audit.at(-1).type, "PAPER_ORDER_FILLED");
});

test("simulates a partial fill from caller-supplied available quantity", () => {
  const result = run({ market: market({ availableQty: 0.5 }) });
  assert.equal(result.status, "partial");
  assert.equal(result.filledQty, 0.5);
  assert.equal(result.remainingQty, 1.5);
});

test("records no fill when limit is not touched", () => {
  const result = run({ market: market({ low: 100.5 }) });
  assert.equal(result.status, "no_fill");
  assert.equal(result.filledQty, 0);
  assert.equal(result.remainingQty, 2);
});

test("rejects duplicate order identifiers", () => {
  const result = run({ priorExecutions: [{ orderId: "paper-001" }] });
  assert.equal(result.code, "DUPLICATE_ORDER_ID");
  assert.equal(result.status, "rejected");
});

test("fails closed on stale market data", () => {
  const result = run({ market: market({ timestampMs: nowMs - 120_000 }) });
  assert.equal(result.code, "STALE_MARKET_DATA");
});

test("rejects malformed OHLC and unsupported instruments", () => {
  assert.equal(run({ market: market({ high: 98 }) }).code, "INVALID_MARKET_BAR");
  assert.equal(run({ order: order({ instrument: "DOGE-USDT-SWAP" }) }).code, "UNSUPPORTED_INSTRUMENT");
});

test("rejects invalid fee and quantity inputs", () => {
  assert.equal(run({ feeRateBps: -1 }).code, "INVALID_SIMULATION_POLICY");
  assert.equal(run({ order: order({ quantity: 0 }) }).code, "INVALID_ORDER_NUMERIC");
});

test("does not infer liquidity or costs when required inputs are missing", () => {
  const noLiquidity = run({ market: market({ availableQty: undefined }) });
  assert.equal(noLiquidity.code, "INVALID_MARKET_BAR");
  const noFee = simulatePaperLimitOrder({ order: order(), market: market(), nowMs });
  assert.equal(noFee.code, "INVALID_SIMULATION_POLICY");
});

test("uses better opening price when market opens through a limit", () => {
  const result = run({ market: market({ open: 98, low: 97, high: 102, close: 100 }) });
  assert.equal(result.averageFillPrice, 98);
});

test("applies signed funding cash flows according to position side", () => {
  const longPays = run({ fundingRate: 0.0001, fundingPeriods: 2 });
  assert.equal(longPays.funding, 0.04);

  const shortReceives = run({
    order: order({ side: "sell" }), fundingRate: 0.0001, fundingPeriods: 2
  });
  assert.ok(Math.abs(shortReceives.funding - (-0.0404)) < 1e-12);

  const longReceives = run({ fundingRate: -0.0001, fundingPeriods: 2 });
  assert.equal(longReceives.funding, -0.04);

  const shortPays = run({
    order: order({ side: "sell" }), fundingRate: -0.0001, fundingPeriods: 2
  });
  assert.ok(Math.abs(shortPays.funding - 0.0404) < 1e-12);
});

test("uses contract face value when calculating USDT notional, fees and funding", () => {
  const result = run({ market: market({ contractValue: 0.01 }) });
  assert.equal(result.fees, 0.001);
  assert.equal(result.funding, 0.0004);
  assert.equal(result.assumptions.quantityUnit, "contracts");
  assert.equal(result.assumptions.contractValue, 0.01);
});

test("rejects a missing contract multiplier instead of assuming one", () => {
  const result = run({ market: market({ contractValue: undefined }) });
  assert.equal(result.code, "INVALID_MARKET_BAR");
});
