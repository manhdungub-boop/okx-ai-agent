const INSTRUMENTS = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];
const PNL_SOURCES = new Set(["okx_demo_fills", "okx_demo_funding"]);
function fail(code) { throw new Error(code); }
function amount(value, optional = false) {
  if (optional && (value === "" || value === null || value === undefined)) return 0;
  if (typeof value !== "string" || !value.trim()) fail("POSITION_HISTORY_AMOUNT_INVALID");
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail("POSITION_HISTORY_AMOUNT_INVALID");
  return parsed;
}

/**
 * Read-only diagnostic comparison. It is intentionally never a Risk Engine
 * input: positions-history is an aggregate position feed, while fills/funding
 * are event feeds with different boundaries and possible missing components.
 */
export function reconcileOkxDemoPnl({
  mode, positionsHistory, positionsHistoryComplete, ledgerEvents,
  windowStart, windowEnd, toleranceUsdt = 0.000001
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!positionsHistory || positionsHistory.source !== "OKX_DEMO_PRIVATE_REST" ||
      positionsHistory.mode !== "demo" || positionsHistory.readOnly !== true ||
      !Array.isArray(positionsHistory.data)) fail("UNTRUSTED_POSITION_HISTORY");
  if (typeof positionsHistoryComplete !== "boolean") fail("HISTORY_COMPLETENESS_REQUIRED");
  if (!Array.isArray(ledgerEvents)) fail("STRATEGY_LEDGER_EVENTS_REQUIRED");
  if (!Number.isSafeInteger(windowStart) || !Number.isSafeInteger(windowEnd) ||
      windowStart < 0 || windowEnd < windowStart ||
      typeof toleranceUsdt !== "number" || !Number.isFinite(toleranceUsdt) || toleranceUsdt < 0) {
    fail("INVALID_RECONCILIATION_WINDOW");
  }

  const positionTotals = Object.fromEntries(INSTRUMENTS.map(id => [id, {
    records: 0, realizedPnlUsdt: 0, pnlUsdt: 0, feeUsdt: 0,
    fundingFeeUsdt: 0, liquidationPenaltyUsdt: 0, settledPnlUsdt: 0,
    componentConsistency: true
  }]));
  const seenPositionIds = new Set();

  for (const row of positionsHistory.data) {
    if (!row || row.instType !== "SWAP" || !INSTRUMENTS.includes(row.instId) ||
        row.mgnMode !== "isolated" || typeof row.posId !== "string" || !row.posId ||
        typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime)) {
      fail("POSITION_HISTORY_RECORD_INVALID");
    }
    const occurredAt = Number(row.uTime);
    if (!Number.isSafeInteger(occurredAt)) fail("POSITION_HISTORY_TIMESTAMP_INVALID");
    if (occurredAt < windowStart || occurredAt > windowEnd) continue;
    const key = row.instId + ":" + row.posId;
    if (seenPositionIds.has(key)) fail("POSITION_HISTORY_DUPLICATE_POSITION_ID");
    seenPositionIds.add(key);

    const pnl = amount(row.pnl);
    const fee = amount(row.fee);
    const fundingFee = amount(row.fundingFee);
    const liquidationPenalty = amount(row.liqPenalty);
    const settledPnl = amount(row.settledPnl, true);
    const realized = amount(row.realizedPnl);
    const components = pnl + fee + fundingFee + liquidationPenalty + settledPnl;
    const total = positionTotals[row.instId];
    total.records += 1;
    total.pnlUsdt += pnl;
    total.feeUsdt += fee;
    total.fundingFeeUsdt += fundingFee;
    total.liquidationPenaltyUsdt += liquidationPenalty;
    total.settledPnlUsdt += settledPnl;
    total.realizedPnlUsdt += realized;
    if (Math.abs(components - realized) > toleranceUsdt) total.componentConsistency = false;
  }

  const importedTotals = Object.fromEntries(INSTRUMENTS.map(id => [id, {
    fillAndFundingUsdt: 0, fillUsdt: 0, fundingUsdt: 0, eventCount: 0
  }]));
  const seenEventIds = new Set();
  const seenSourceRefs = new Set();
  for (const event of ledgerEvents) {
    if (!event || event.eventType !== "realized_pnl" || !PNL_SOURCES.has(event.source)) continue;
    if (!Number.isSafeInteger(event.occurredAt) ||
        typeof event.eventId !== "string" || !event.eventId.trim() ||
        typeof event.sourceRef !== "string" || !event.sourceRef.trim() ||
        typeof event.pnlUsdt !== "number" || !Number.isFinite(event.pnlUsdt)) {
      fail("IMPORTED_PNL_EVENT_INVALID");
    }
    const eventKey = event.eventId;
    const sourceKey = event.source + "\\u0000" + event.sourceRef;
    if (seenEventIds.has(eventKey) || seenSourceRefs.has(sourceKey)) {
      fail("IMPORTED_PNL_DUPLICATE_SOURCE_EVENT");
    }
    seenEventIds.add(eventKey);
    seenSourceRefs.add(sourceKey);
    if (event.occurredAt < windowStart || event.occurredAt > windowEnd) continue;
    const instrumentId = event.details?.instrumentId;
    if (!INSTRUMENTS.includes(instrumentId)) fail("IMPORTED_PNL_EVENT_INVALID");
    const total = importedTotals[instrumentId];
    total.fillAndFundingUsdt += event.pnlUsdt;
    total.eventCount += 1;
    if (event.source === "okx_demo_fills") total.fillUsdt += event.pnlUsdt;
    if (event.source === "okx_demo_funding") total.fundingUsdt += event.pnlUsdt;
  }

  const instruments = INSTRUMENTS.map(instrumentId => {
    const exchange = positionTotals[instrumentId];
    const imported = importedTotals[instrumentId];
    const differenceUsdt = imported.fillAndFundingUsdt - exchange.realizedPnlUsdt;
    const matchedWithinTolerance = Math.abs(differenceUsdt) <= toleranceUsdt;
    return Object.freeze({
      instrumentId,
      positionsHistoryRecords: exchange.records,
      exchangeRealizedPnlUsdt: exchange.realizedPnlUsdt,
      exchangeComponents: Object.freeze({
        closingPnlUsdt: exchange.pnlUsdt,
        feesUsdt: exchange.feeUsdt,
        fundingUsdt: exchange.fundingFeeUsdt,
        liquidationPenaltyUsdt: exchange.liquidationPenaltyUsdt,
        settledPnlUsdt: exchange.settledPnlUsdt
      }),
      importedFillAndFundingUsdt: imported.fillAndFundingUsdt,
      importedFillUsdt: imported.fillUsdt,
      importedFundingUsdt: imported.fundingUsdt,
      importedEventCount: imported.eventCount,
      differenceUsdt,
      matchedWithinTolerance,
      exchangeComponentConsistency: exchange.componentConsistency
    });
  });

  const hasComponentMismatch = instruments.some(x => !x.exchangeComponentConsistency);
  const hasGap = instruments.some(x => !x.matchedWithinTolerance);
  const status = !positionsHistoryComplete ? "HISTORY_INCOMPLETE"
    : hasComponentMismatch ? "EXCHANGE_COMPONENT_MISMATCH"
    : hasGap ? "RECONCILIATION_GAP"
    : "MATCHED_NOT_PROOF_OF_COMPLETENESS";

  return Object.freeze({
    mode: "demo", readOnly: true, riskEngineEligible: false,
    status, windowStart, windowEnd, toleranceUsdt,
    positionsHistoryComplete,
    instruments: Object.freeze(instruments),
    limitations: Object.freeze([
      "Positions history is an aggregate position feed; fills and funding are event feeds.",
      "Position opening events or fees may fall outside the selected time window.",
      "Liquidation penalties and settled PnL are reported separately and are not imported into the strategy ledger by this comparison.",
      "A numerical match does not prove complete history, equity reconciliation, or absence of other account balance adjustments."
    ])
  });
}
