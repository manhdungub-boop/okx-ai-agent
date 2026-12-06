import { runPaperTradingPipeline } from "./paper-trading-pipeline.js";

const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const ALLOWED_BARS = new Set(["1m", "3m", "5m", "15m", "30m", "1H", "2H", "4H"]);
const finitePositive = value => Number.isFinite(value) && value > 0;
const finiteNonNegative = value => Number.isFinite(value) && value >= 0;
const onStep = (value, step) => {
  const units = value / step;
  return Number.isFinite(units) && Math.abs(units - Math.round(units)) <= Number.EPSILON * Math.max(1, Math.abs(units)) * 8;
};

/**
 * Fetches one public, confirmed OKX candle and passes it only to the offline
 * Paper Trading pipeline. This function has no exchange order/account client.
 */
export async function runOkxPublicPaperCycle({
  adapter,
  ledger,
  order,
  maxFillQty,
  bar = "1m",
  nowMs = Date.now(),
  maxMarketAgeMs = 120_000,
  feeRateBps,
  fundingRate = 0,
  fundingPeriods = 0
} = {}) {
  if (!adapter || typeof adapter.getLatestConfirmedBar !== "function") {
    throw new Error("OKX_PUBLIC_PAPER_ADAPTER_REQUIRED");
  }
  if (!ledger || typeof ledger.getControlState !== "function" ||
      typeof ledger.recordFill !== "function") {
    throw new Error("PAPER_LEDGER_REQUIRED");
  }
  if (!order || typeof order !== "object" ||
      typeof order.orderId !== "string" || !order.orderId.trim() ||
      !ALLOWED_INSTRUMENTS.has(order.instrument) ||
      !["buy", "sell"].includes(order.side) ||
      !finitePositive(order.quantity) || !finitePositive(order.limitPrice)) {
    throw new Error("PAPER_ORDER_INVALID");
  }
  if (!ALLOWED_BARS.has(bar) || !finitePositive(maxFillQty) ||
      !finiteNonNegative(feeRateBps) || !Number.isFinite(fundingRate) ||
      !finiteNonNegative(fundingPeriods) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0 ||
      !Number.isSafeInteger(maxMarketAgeMs) || maxMarketAgeMs < 1_000 ||
      maxMarketAgeMs > 21_600_000) {
    throw new Error("INVALID_OKX_PUBLIC_PAPER_CYCLE_POLICY");
  }

  // Avoid a public network request when the simulated portfolio is halted.
  // The pipeline checks again after the fetch to cover a concurrent halt.
  if (ledger.getControlState().halted) {
    return {
      ok: false, status: "halted", code: "PAPER_KILL_SWITCH_ACTIVE",
      orderId: order.orderId, execution: null, ledger: null
    };
  }

  const market = await adapter.getLatestConfirmedBar({
    instId: order.instrument,
    bar,
    maxFillQty,
    nowMs,
    maxMarketAgeMs
  });
  if (!market || market.source !== "OKX_PUBLIC_CONFIRMED_CANDLE" ||
      market.authenticated !== false || market.instrument !== order.instrument ||
      market.liquidityAssumption !== "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY" ||
      !finitePositive(market.contractValue) ||
      market.contractValueCurrency !== (order.instrument.startsWith("BTC-") ? "BTC" : "ETH") ||
      market.settlementCurrency !== "USDT" ||
      !finitePositive(market.lotSize) || !finitePositive(market.minSize) ||
      !finitePositive(market.priceTick) || market.minSize < market.lotSize ||
      !onStep(market.minSize, market.lotSize) ||
      !onStep(order.quantity, market.lotSize) || order.quantity < market.minSize ||
      !onStep(maxFillQty, market.lotSize) || maxFillQty < market.minSize ||
      !onStep(order.limitPrice, market.priceTick)) {
    throw new Error("OKX_PUBLIC_PAPER_MARKET_OR_ORDER_RULES_INVALID");
  }

  return runPaperTradingPipeline({
    ledger,
    order,
    market,
    feeRateBps,
    fundingRate,
    fundingPeriods,
    nowMs,
    maxMarketAgeMs
  });
}
