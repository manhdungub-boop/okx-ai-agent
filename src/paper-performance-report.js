const text = value => typeof value === "string" && value.trim().length > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;

export function calculatePaperMaximumDrawdown(snapshots) {
  if (!Array.isArray(snapshots)) throw new Error("PAPER_EQUITY_SNAPSHOTS_REQUIRED");
  let peak = null;
  let maxDrawdownUsdt = 0;
  let previousTime = -1;
  for (const snapshot of snapshots) {
    if (!snapshot || !timestamp(snapshot.occurredAt) || snapshot.occurredAt < previousTime ||
        typeof snapshot.equityUsdt !== "number" || !Number.isFinite(snapshot.equityUsdt) ||
        snapshot.equityUsdt < 0) throw new Error("PAPER_EQUITY_SNAPSHOT_INVALID");
    previousTime = snapshot.occurredAt;
    peak = peak === null ? snapshot.equityUsdt : Math.max(peak, snapshot.equityUsdt);
    maxDrawdownUsdt = Math.max(maxDrawdownUsdt, peak - snapshot.equityUsdt);
  }
  return snapshots.length >= 2 ? maxDrawdownUsdt : null;
}

/**
 * Reconstructs FIFO closed and still-open lots from immutable paper fills.
 * Unmatched lots retain their remaining entry fee/funding allocations so the
 * ledger's realized PnL can be reconciled without misclassifying open costs.
 */
export function reconstructPaperLotAccounting(events) {
  if (!Array.isArray(events)) throw new Error("PAPER_AUDIT_EVENTS_REQUIRED");
  const books = new Map();
  const closedLots = [];
  for (const event of events) {
    if (!event || event.eventType !== "fill") continue;
    const fill = event.payload;
    if (!fill || !["buy", "sell"].includes(fill.side) ||
        !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(fill.instrument) ||
        !Number.isFinite(fill.quantity) || fill.quantity <= 0 ||
        !Number.isFinite(fill.contractValue) || fill.contractValue <= 0 ||
        !Number.isFinite(fill.price) || fill.price <= 0 ||
        !Number.isFinite(fill.feesUsdt) || fill.feesUsdt < 0 ||
        !Number.isFinite(fill.fundingUsdt) ||
        !timestamp(event.occurredAt) || !text(event.eventId)) {
      throw new Error("PAPER_AUDIT_FILL_INVALID");
    }
    const direction = fill.side === "buy" ? 1 : -1;
    const lots = books.get(fill.instrument) ?? [];
    let remaining = fill.quantity;
    const feePerUnit = fill.feesUsdt / fill.quantity;
    const fundingPerUnit = fill.fundingUsdt / fill.quantity;
    while (remaining > 0 && lots.length && Math.sign(lots[0].direction) !== direction) {
      const lot = lots[0];
      const matched = Math.min(remaining, lot.remaining);
      if (lot.contractValue !== fill.contractValue) throw new Error("PAPER_CONTRACT_VALUE_CHANGED");
      const grossPnlUsdt = matched * fill.contractValue * (fill.price - lot.price) * lot.direction;
      const entryFeesUsdt = matched * lot.feePerUnit;
      const exitFeesUsdt = matched * feePerUnit;
      const fundingUsdt = matched * (lot.fundingPerUnit + fundingPerUnit);
      closedLots.push(Object.freeze({
        instrument: fill.instrument, entryEventId: lot.eventId, exitEventId: event.eventId,
        quantity: matched, direction: lot.direction > 0 ? "long" : "short",
        grossPnlUsdt, entryFeesUsdt, exitFeesUsdt, fundingUsdt,
        netPnlUsdt: grossPnlUsdt - entryFeesUsdt - exitFeesUsdt - fundingUsdt,
        closedAt: event.occurredAt, matchingMethod: "FIFO"
      }));
      lot.remaining -= matched;
      remaining -= matched;
      if (lot.remaining <= Number.EPSILON) lots.shift();
    }
    if (remaining > Number.EPSILON) {
      lots.push({
        instrument: fill.instrument, eventId: event.eventId, direction,
        price: fill.price, remaining, feePerUnit, fundingPerUnit, contractValue: fill.contractValue
      });
    }
    books.set(fill.instrument, lots);
  }
  const openLots = [];
  for (const lots of books.values()) {
    for (const lot of lots) {
      openLots.push(Object.freeze({
        instrument: lot.instrument, entryEventId: lot.eventId,
        quantity: lot.remaining, direction: lot.direction > 0 ? "long" : "short",
        entryPrice: lot.price, contractValue: lot.contractValue,
        remainingEntryFeesUsdt: lot.remaining * lot.feePerUnit,
        remainingFundingUsdt: lot.remaining * lot.fundingPerUnit
      }));
    }
  }
  return Object.freeze({
    closedLots: Object.freeze(closedLots),
    openLots: Object.freeze(openLots)
  });
}

export function reconstructPaperClosedLots(events) {
  return reconstructPaperLotAccounting(events).closedLots;
}

/**
 * Compares the portfolio ledger's realized PnL (which immediately books all
 * fill costs) with FIFO closed-lot net PnL after reserving costs on open lots.
 */
export function reconcilePaperLedgerWithFifo({ events, ledgerRealizedPnlUsdt, toleranceUsdt = 1e-8 } = {}) {
  if (!Array.isArray(events) || typeof ledgerRealizedPnlUsdt !== "number" ||
      !Number.isFinite(ledgerRealizedPnlUsdt) ||
      typeof toleranceUsdt !== "number" || !Number.isFinite(toleranceUsdt) || toleranceUsdt < 0) {
    throw new Error("PAPER_FIFO_RECONCILIATION_INPUT_INVALID");
  }
  const accounting = reconstructPaperLotAccounting(events);
  const closedNetPnlUsdt = accounting.closedLots.reduce((sum, lot) => sum + lot.netPnlUsdt, 0);
  const openUnmatchedAdjustmentsUsdt = accounting.openLots.reduce(
    (sum, lot) => sum + lot.remainingEntryFeesUsdt + lot.remainingFundingUsdt, 0
  );
  const expectedLedgerRealizedPnlUsdt = closedNetPnlUsdt - openUnmatchedAdjustmentsUsdt;
  const differenceUsdt = ledgerRealizedPnlUsdt - expectedLedgerRealizedPnlUsdt;
  return Object.freeze({
    status: Math.abs(differenceUsdt) <= toleranceUsdt ? "matched" : "mismatch",
    ledgerRealizedPnlUsdt, fifoClosedNetPnlUsdt: closedNetPnlUsdt,
    openUnmatchedAdjustmentsUsdt,
    openUnrealizedCostsUsdt: openUnmatchedAdjustmentsUsdt, expectedLedgerRealizedPnlUsdt,
    differenceUsdt, toleranceUsdt,
    closedLotCount: accounting.closedLots.length,
    openLotCount: accounting.openLots.length,
    method: "FIFO_CLOSED_NET_PNL_LESS_UNMATCHED_OPEN_LOT_COSTS",
    note: "Funding is signed: positive means paid (cost), negative means received (income)."
  });
}

/**
 * Builds an auditable snapshot from the local paper ledger.
 * Marks are caller-supplied; this module has no exchange or network adapter.
 */
export function buildPaperPortfolioReport({
  ledger, marks = {}, markSource = null, marksAsOfMs = null,
  nowMs, maxMarkAgeMs = 30_000, reconciliation = { status: "not_performed" }
} = {}) {
  if (!ledger || typeof ledger.getPortfolio !== "function" ||
      typeof ledger.getAuditEvents !== "function" || typeof ledger.getControlState !== "function" ||
      typeof ledger.getEquitySnapshots !== "function") {
    throw new Error("PAPER_REPORT_LEDGER_REQUIRED");
  }
  if (!timestamp(nowMs) || !Number.isSafeInteger(maxMarkAgeMs) || maxMarkAgeMs < 0) {
    throw new Error("PAPER_REPORT_TIMESTAMP_INVALID");
  }
  if (!reconciliation || !["not_performed", "matched", "mismatch", "unavailable"].includes(reconciliation.status)) {
    throw new Error("PAPER_REPORT_RECONCILIATION_STATUS_INVALID");
  }
  const events = ledger.getAuditEvents();
  const quantities = {};
  for (const event of events) {
    if (event.eventType !== "fill") continue;
    const fill = event.payload;
    quantities[fill.instrument] = (quantities[fill.instrument] ?? 0) +
      (fill.side === "buy" ? fill.quantity : -fill.quantity);
  }
  const hasOpenPosition = Object.values(quantities).some(quantity => quantity !== 0);
  if (hasOpenPosition && (!text(markSource) || !timestamp(marksAsOfMs) ||
      marksAsOfMs > nowMs || nowMs - marksAsOfMs > maxMarkAgeMs)) {
    throw new Error("PAPER_REPORT_FRESH_MARKS_REQUIRED");
  }
  const portfolio = ledger.getPortfolio({ marks });
  const positions = Object.entries(portfolio.positions)
    .filter(([, position]) => position.quantity !== 0)
    .map(([instrument, position]) => Object.freeze({
      instrument, quantity: position.quantity, contractValue: position.contractValue, averageEntryPrice: position.averageEntryPrice,
      markPrice: marks[instrument]
    }));
  const equitySnapshots = ledger.getEquitySnapshots();
  const maxDrawdownUsdt = calculatePaperMaximumDrawdown(equitySnapshots);
  const lotAccounting = reconstructPaperLotAccounting(events);
  const closedLots = lotAccounting.closedLots;
  const closedPnl = closedLots.map(lot => lot.netPnlUsdt);
  const wins = closedPnl.filter(value => value > 0);
  const losses = closedPnl.filter(value => value < 0);
  const grossProfitUsdt = wins.reduce((sum, value) => sum + value, 0);
  const grossLossUsdt = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  const fifoReconciliation = reconcilePaperLedgerWithFifo({
    events, ledgerRealizedPnlUsdt: portfolio.realizedPnlUsdt
  });
  const counts = events.reduce((acc, event) => {
    acc[event.eventType] = (acc[event.eventType] ?? 0) + 1;
    return acc;
  }, {});
  return Object.freeze({
    reportType: "PAPER_PORTFOLIO_SNAPSHOT",
    asOfMs: nowMs,
    dataSource: "SQLITE_PAPER_PORTFOLIO_LEDGER",
    marks: positions.length ? Object.freeze({ source: markSource, asOfMs: marksAsOfMs, maxAgeMs: maxMarkAgeMs }) : null,
    reconciliation: Object.freeze({ ...reconciliation }),
    fifoReconciliation,
    control: Object.freeze(ledger.getControlState()),
    eventCount: events.length,
    eventCounts: Object.freeze(counts),
    positions: Object.freeze(positions),
    openLots: lotAccounting.openLots,
    realizedPnlUsdt: portfolio.realizedPnlUsdt,
    unrealizedPnlUsdt: portfolio.unrealizedPnlUsdt,
    totalPnlUsdt: portfolio.totalPnlUsdt,
    feesUsdt: portfolio.feesUsdt,
    fundingUsdt: portfolio.fundingUsdt,
    closedLots,
    performanceRatios: Object.freeze({
      matchedLots: closedLots.length,
      winRate: closedLots.length ? wins.length / closedLots.length : null,
      grossProfitUsdt, grossLossUsdt,
      profitFactor: grossLossUsdt > 0 ? grossProfitUsdt / grossLossUsdt : null,
      netClosedLotPnlUsdt: closedPnl.reduce((sum, value) => sum + value, 0),
      maxDrawdownUsdt,
      equitySnapshotCount: equitySnapshots.length,
      drawdownUnavailableReason: maxDrawdownUsdt === null ? "AT_LEAST_TWO_EQUITY_SNAPSHOTS_REQUIRED" : null,
      matchingMethod: "FIFO_MATCHED_LOTS_NOT_BROKER_TRADE_COUNT"
    })
  });
}
