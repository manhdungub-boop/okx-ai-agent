import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlitePaperPortfolioLedger } from "../src/sqlite-paper-portfolio-ledger.js";
import { runPaperTradingPipeline } from "../src/paper-trading-pipeline.js";

const nowMs = 1_800_000_000_000;
const make = () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-paper-pipeline-"));
  const filename = join(directory, "paper.sqlite");
  const ledger = new SqlitePaperPortfolioLedger({ filename });
  return { directory, ledger, cleanup() { ledger.close(); rmSync(directory, { recursive: true, force: true }); } };
};
const order = (overrides = {}) => ({
  orderId: "paper-order-1", instrument: "BTC-USDT-SWAP",
  side: "buy", quantity: 2, limitPrice: 100, ...overrides
});
const market = (overrides = {}) => ({
  open: 101, high: 103, low: 99, close: 102,
  availableQty: 2, contractValue: 1, timestampMs: nowMs - 1_000, ...overrides
});
const run = (ledger, overrides = {}) => runPaperTradingPipeline({
  ledger, order: order(), market: market(), feeRateBps: 5,
  fundingRate: 0.0001, fundingPeriods: 2, nowMs, ...overrides
});

test("persists a simulated fill into the paper portfolio", () => {
  const ctx = make();
  const result = run(ctx.ledger);
  assert.equal(result.status, "filled");
  assert.equal(result.ledger.appended, true);
  const portfolio = ctx.ledger.getPortfolio({ marks: { "BTC-USDT-SWAP": 105 } });
  assert.equal(portfolio.positions["BTC-USDT-SWAP"].quantity, 2);
  assert.ok(Math.abs(portfolio.realizedPnlUsdt + 0.14) < 1e-9);
  ctx.cleanup();
});

test("persists a partial fill as only the executed quantity", () => {
  const ctx = make();
  const result = run(ctx.ledger, { market: market({ availableQty: 0.5 }) });
  assert.equal(result.status, "partial");
  assert.equal(result.ledger.appended, true);
  assert.equal(ctx.ledger.getPortfolio({ marks: { "BTC-USDT-SWAP": 100 } }).positions["BTC-USDT-SWAP"].quantity, 0.5);
  ctx.cleanup();
});

test("does not write rejected or no-fill simulations", () => {
  const ctx = make();
  assert.equal(run(ctx.ledger, { market: market({ low: 100.5 }) }).status, "no_fill");
  assert.equal(run(ctx.ledger, { order: order({ quantity: 0 }) }).status, "rejected");
  assert.equal(ctx.ledger.getAuditEvents().length, 0);
  ctx.cleanup();
});

test("replaying the same order and bar is idempotent", () => {
  const ctx = make();
  assert.equal(run(ctx.ledger).ledger.appended, true);
  assert.equal(run(ctx.ledger).ledger.duplicate, true);
  assert.equal(ctx.ledger.getAuditEvents().length, 1);
  assert.equal(ctx.ledger.getPortfolio({ marks: { "BTC-USDT-SWAP": 100 } }).positions["BTC-USDT-SWAP"].quantity, 2);
  ctx.cleanup();
});

test("kill switch blocks the pipeline before simulation or ledger writes", () => {
  const ctx = make();
  ctx.ledger.halt({ eventId: "halt", occurredAt: nowMs - 2_000, reason: "risk stop" });
  const result = run(ctx.ledger);
  assert.equal(result.code, "PAPER_KILL_SWITCH_ACTIVE");
  assert.equal(result.execution, null);
  assert.equal(ctx.ledger.getAuditEvents().length, 1);
  ctx.cleanup();
});

test("changed data for the same order/bar key is rejected as an event collision", () => {
  const ctx = make();
  run(ctx.ledger);
  assert.throws(
    () => run(ctx.ledger, { feeRateBps: 10 }),
    /PAPER_EVENT_ID_COLLISION/
  );
  assert.equal(ctx.ledger.getAuditEvents().length, 1);
  ctx.cleanup();
});

test("requires a durable ledger and safe event timestamp", () => {
  assert.throws(() => runPaperTradingPipeline({ order: order() }), /PAPER_LEDGER_REQUIRED/);
  const ctx = make();
  assert.throws(() => run(ctx.ledger, { market: market({ timestampMs: nowMs - 499.5 }) }), /INVALID_PAPER_EVENT_TIMESTAMP/);
  assert.equal(ctx.ledger.getAuditEvents().length, 0);
  ctx.cleanup();
});

test("persists signed funding receipts in the SQLite paper ledger", () => {
  const longCtx = make();
  const long = run(longCtx.ledger, { fundingRate: -0.0001, fundingPeriods: 2 });
  assert.equal(long.status, "filled");
  assert.equal(long.execution.funding, -0.04);
  const longPortfolio = longCtx.ledger.getPortfolio({ marks: { "BTC-USDT-SWAP": 100 } });
  assert.ok(Math.abs(longPortfolio.fundingUsdt - (-0.04)) < 1e-12);
  assert.ok(Math.abs(longPortfolio.realizedPnlUsdt - (-0.06)) < 1e-12);
  longCtx.cleanup();

  const shortCtx = make();
  const short = run(shortCtx.ledger, {
    order: order({ side: "sell" }), fundingRate: 0.0001, fundingPeriods: 2
  });
  assert.equal(short.status, "filled");
  assert.ok(Math.abs(short.execution.funding - (-0.0404)) < 1e-12);
  const shortPortfolio = shortCtx.ledger.getPortfolio({ marks: { "BTC-USDT-SWAP": 101 } });
  assert.ok(Math.abs(shortPortfolio.fundingUsdt - (-0.0404)) < 1e-12);
  assert.ok(Math.abs(shortPortfolio.realizedPnlUsdt - (-0.0606)) < 1e-12);
  shortCtx.cleanup();
});

test("uses contract face value consistently for ledger PnL, fees and funding", () => {
  const ctx = make();
  const result = run(ctx.ledger, {
    market: market({ contractValue: 0.01 }),
    fundingRate: 0.0001,
    fundingPeriods: 2
  });
  assert.equal(result.status, "filled");
  assert.ok(Math.abs(result.execution.fees - 0.001) < 1e-12);
  assert.ok(Math.abs(result.execution.funding - 0.0004) < 1e-12);
  const portfolio = ctx.ledger.getPortfolio({ marks: { "BTC-USDT-SWAP": 110 } });
  assert.ok(Math.abs(portfolio.unrealizedPnlUsdt - 0.2) < 1e-12);
  assert.ok(Math.abs(portfolio.realizedPnlUsdt + 0.0014) < 1e-12);
  assert.equal(portfolio.positions["BTC-USDT-SWAP"].contractValue, 0.01);
  ctx.cleanup();
});
