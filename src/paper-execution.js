const finitePositive = (value) => Number.isFinite(value) && value > 0;
const finiteNonNegative = (value) => Number.isFinite(value) && value >= 0;

function reject(code, message, orderId = null) {
  return {
    ok: false,
    status: "rejected",
    code,
    message,
    orderId,
    filledQty: 0,
    remainingQty: null,
    averageFillPrice: null,
    fees: 0,
    funding: 0,
    audit: [{ type: "PAPER_ORDER_REJECTED", code, orderId }]
  };
}

/**
 * Deterministic, offline-only simulation of one limit order against one OHLC bar.
 * This module intentionally has no exchange client, network, credential, or order-routing dependency.
 */
export function simulatePaperLimitOrder({
  order,
  market,
  feeRateBps,
  fundingRate = 0,
  fundingPeriods = 0,
  nowMs,
  maxMarketAgeMs = 60_000,
  priorExecutions = []
} = {}) {
  if (!order || typeof order !== "object" || !market || typeof market !== "object") {
    return reject("PAPER_INPUT_REQUIRED", "Order and market inputs are required.");
  }

  const { orderId, instrument, side, quantity, limitPrice } = order;
  if (typeof orderId !== "string" || !orderId.trim()) {
    return reject("INVALID_ORDER_ID", "A non-empty orderId is required.", orderId ?? null);
  }
  if (!["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(instrument)) {
    return reject("UNSUPPORTED_INSTRUMENT", "Only BTC-USDT-SWAP and ETH-USDT-SWAP are supported.", orderId);
  }
  if (!["buy", "sell"].includes(side)) {
    return reject("INVALID_SIDE", "Side must be buy or sell.", orderId);
  }
  if (!finitePositive(quantity) || !finitePositive(limitPrice)) {
    return reject("INVALID_ORDER_NUMERIC", "Quantity and limitPrice must be finite positive numbers.", orderId);
  }
  if (!finiteNonNegative(feeRateBps) || !finiteNonNegative(fundingPeriods) ||
      !Number.isFinite(fundingRate) || !finitePositive(nowMs) ||
      !finitePositive(maxMarketAgeMs)) {
    return reject("INVALID_SIMULATION_POLICY", "Fee, funding, clock, or freshness policy is invalid.", orderId);
  }
  if (!Array.isArray(priorExecutions)) {
    return reject("INVALID_EXECUTION_HISTORY", "priorExecutions must be an array.", orderId);
  }
  if (priorExecutions.some((item) => item?.orderId === orderId)) {
    return reject("DUPLICATE_ORDER_ID", "This orderId already has a recorded paper execution.", orderId);
  }

  const { open, high, low, close, availableQty, timestampMs, contractValue } = market;
  if (![open, high, low, close, availableQty, timestampMs, contractValue].every(Number.isFinite) ||
      ![open, high, low, close, availableQty].every(finiteNonNegative) || !finitePositive(contractValue) ||
      ![open, high, low, close].every(finitePositive) || availableQty < 0 ||
      high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
    return reject("INVALID_MARKET_BAR", "OHLC bar or availableQty is invalid.", orderId);
  }
  if (timestampMs > nowMs || nowMs - timestampMs > maxMarketAgeMs) {
    return reject("STALE_MARKET_DATA", "Market bar is stale or from the future.", orderId);
  }

  const touched = side === "buy" ? low <= limitPrice : high >= limitPrice;
  const audit = [{ type: "PAPER_ORDER_ACCEPTED", orderId, instrument, side }];
  if (!touched || availableQty === 0) {
    audit.push({ type: "PAPER_ORDER_NO_FILL", orderId });
    return {
      ok: true, status: "no_fill", code: "LIMIT_NOT_TOUCHED", orderId,
      filledQty: 0, remainingQty: quantity, averageFillPrice: null,
      fees: 0, funding: 0, audit
    };
  }

  // Conservative bar-only model: use the limit price unless the bar opened
  // through the limit, in which case grant the better opening price.
  const fillPrice = side === "buy" ? Math.min(limitPrice, open) : Math.max(limitPrice, open);
  const filledQty = Math.min(quantity, availableQty);
  const remainingQty = quantity - filledQty;
  const notional = filledQty * contractValue * fillPrice;
  const fees = notional * feeRateBps / 10_000;
  // OKX fundingRate convention: positive rates charge longs and credit shorts;
  // negative rates reverse the cash flow. Positive funding is a cost, negative is a receipt.
  const funding = notional * (side === "buy" ? fundingRate : -fundingRate) * fundingPeriods;
  const status = remainingQty === 0 ? "filled" : "partial";
  audit.push({
    type: status === "filled" ? "PAPER_ORDER_FILLED" : "PAPER_ORDER_PARTIALLY_FILLED",
    orderId, filledQty, fillPrice, remainingQty
  });

  return {
    ok: true, status, code: status === "filled" ? "FILLED" : "PARTIAL_FILL",
    orderId, filledQty, remainingQty, averageFillPrice: fillPrice,
    fees, funding,
    assumptions: {
      executionModel: "single_ohlc_bar_limit_touch",
      priceModel: "limit_or_better_open",
      availableQtySource: "caller_supplied",
      quantityUnit: "contracts", contractValue,
      fundingRate, fundingPeriods
    },
    audit
  };
}
