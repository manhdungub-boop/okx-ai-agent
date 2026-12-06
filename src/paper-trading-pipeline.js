import { simulatePaperLimitOrder } from "./paper-execution.js";

/**
 * One-bar paper pipeline. It is deliberately offline-only: it accepts a ledger
 * instance and caller-supplied market data, and has no exchange/network adapter.
 * A single order is simulated against exactly one bar; partial fills are final
 * for this simulation and are not carried to later bars.
 */
export function runPaperTradingPipeline({
  ledger, order, market, feeRateBps, fundingRate = 0,
  fundingPeriods = 0, nowMs, maxMarketAgeMs = 60_000
} = {}) {
  if (!ledger || typeof ledger.getControlState !== "function" ||
      typeof ledger.recordFill !== "function") {
    throw new Error("PAPER_LEDGER_REQUIRED");
  }
  if (ledger.getControlState().halted) {
    return {
      ok: false, status: "halted", code: "PAPER_KILL_SWITCH_ACTIVE",
      orderId: order?.orderId ?? null, execution: null, ledger: null
    };
  }

  const execution = simulatePaperLimitOrder({
    order, market, feeRateBps, fundingRate, fundingPeriods,
    nowMs, maxMarketAgeMs
  });
  if (!execution.ok || execution.filledQty <= 0) {
    return { ok: execution.ok, status: execution.status, code: execution.code,
      orderId: execution.orderId, execution, ledger: null };
  }
  if (!Number.isSafeInteger(market?.timestampMs) || market.timestampMs < 0) {
    throw new Error("INVALID_PAPER_EVENT_TIMESTAMP");
  }

  // Stable across retries for this order/bar. Changed fill data under the same
  // key is rejected by the ledger's payload-collision check.
  const eventId = `paper-fill:${order.orderId}:${market.timestampMs}`;
  const ledgerResult = ledger.recordFill({
    eventId,
    executionId: order.orderId,
    occurredAt: market.timestampMs,
    instrument: order.instrument,
    side: order.side,
    quantity: execution.filledQty,
    contractValue: market.contractValue,
    price: execution.averageFillPrice,
    feesUsdt: execution.fees,
    fundingUsdt: execution.funding
  });
  return {
    ok: true, status: execution.status, code: execution.code,
    orderId: execution.orderId, execution, ledger: ledgerResult
  };
}
