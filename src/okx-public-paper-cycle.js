import { runPaperTradingPipeline } from "./paper-trading-pipeline.js";

const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);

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
  if (!order || !ALLOWED_INSTRUMENTS.has(order.instrument)) {
    throw new Error("PAPER_ORDER_INSTRUMENT_NOT_ALLOWED");
  }
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0 ||
      !Number.isSafeInteger(maxMarketAgeMs) || maxMarketAgeMs < 1_000 ||
      maxMarketAgeMs > 21_600_000) {
    throw new Error("INVALID_OKX_PUBLIC_PAPER_CYCLE_POLICY");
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
      market.liquidityAssumption !== "CALLER_SUPPLIED_SIMULATED_FILL_CAP_NOT_EXCHANGE_LIQUIDITY") {
    throw new Error("OKX_PUBLIC_PAPER_MARKET_UNTRUSTED");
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
