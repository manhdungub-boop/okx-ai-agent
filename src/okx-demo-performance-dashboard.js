const ALLOWED_SOURCES = new Set([
  "okx_demo_fills", "okx_demo_funding"
]);
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
function fail(code) { throw new Error(code); }

export function calculateOkxDemoEquityDrawdown(snapshots) {
  if (!Array.isArray(snapshots)) fail("DEMO_EQUITY_SNAPSHOTS_REQUIRED");
  let peak = null;
  let maxDrawdownUsdt = 0;
  let maxDrawdownPct = 0;
  let previousAt = -1;
  for (const item of snapshots) {
    if (!item || !timestamp(item.occurredAt) || item.occurredAt < previousAt ||
        !finite(item.equityUsdt) || item.equityUsdt <= 0) {
      fail("DEMO_EQUITY_SNAPSHOT_INVALID");
    }
    previousAt = item.occurredAt;
    peak = peak === null ? item.equityUsdt : Math.max(peak, item.equityUsdt);
    const drawdown = peak - item.equityUsdt;
    maxDrawdownUsdt = Math.max(maxDrawdownUsdt, drawdown);
    maxDrawdownPct = Math.max(maxDrawdownPct, peak > 0 ? drawdown / peak * 100 : 0);
  }
  return Object.freeze({
    maxDrawdownUsdt: snapshots.length >= 2 ? maxDrawdownUsdt : null,
    maxDrawdownPct: snapshots.length >= 2 ? maxDrawdownPct : null,
    peakEquityUsdt: peak,
    snapshotCount: snapshots.length,
    unavailableReason: snapshots.length < 2 ? "AT_LEAST_TWO_EQUITY_SNAPSHOTS_REQUIRED" : null
  });
}

/**
 * Builds a read-only, source-separated OKX Demo dashboard summary.
 * It reads persisted strategy-ledger events only; it has no exchange client,
 * no write methods, and no dependency on paper portfolio state.
 */
export function buildOkxDemoPerformanceDashboard({
  mode, ledger, importIntegrity, pnlReconciliation = null,
  pnlCompletenessEvidence = null, accountBillPnlReconciliation = null,
  cashReconciliation = null, billClassification = null,
  nowMs, maxEquitySnapshotAgeMs = 30000, paperReport = null
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!ledger || typeof ledger.getEvents !== "function") fail("DEMO_DASHBOARD_LEDGER_REQUIRED");
  if (!timestamp(nowMs) || !Number.isSafeInteger(maxEquitySnapshotAgeMs) ||
      maxEquitySnapshotAgeMs < 0) fail("DEMO_DASHBOARD_TIME_INVALID");
  if (!importIntegrity || importIntegrity.mode !== "demo" ||
      importIntegrity.readOnly !== true || importIntegrity.mutatesLedger !== false ||
      !["PASS", "FAIL"].includes(importIntegrity.status)) {
    fail("DEMO_IMPORT_INTEGRITY_REQUIRED");
  }

  const events = ledger.getEvents();
  if (!Array.isArray(events)) fail("DEMO_DASHBOARD_EVENTS_INVALID");
  const pnlEvents = events.filter(event => event?.eventType === "realized_pnl");
  const equityEvents = events.filter(event => event?.eventType === "equity_snapshot");
  let realizedPnlUsdt = 0;
  let feesUsdt = 0;
  let fundingUsdt = 0;
  for (const event of pnlEvents) {
    if (!event || !timestamp(event.occurredAt) || !finite(event.pnlUsdt) ||
        !ALLOWED_SOURCES.has(event.source) ||
        !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(event.details?.instrumentId)) {
      fail("DEMO_DASHBOARD_PNL_EVENT_INVALID");
    }
    realizedPnlUsdt += event.pnlUsdt;
    if (event.source === "okx_demo_fills") {
      const fee = event.details?.feeUsdt;
      if (!finite(fee)) fail("DEMO_DASHBOARD_FILL_FEE_MISSING");
      feesUsdt += fee;
    } else {
      const funding = event.details?.balanceChangeUsdt;
      if (!finite(funding)) fail("DEMO_DASHBOARD_FUNDING_AMOUNT_MISSING");
      fundingUsdt += funding;
    }
  }
  const snapshots = equityEvents.map(event => {
    if (!event || !timestamp(event.occurredAt) || !finite(event.equityUsdt) ||
        event.source !== "okx_demo_account_position_risk" ||
        event.details?.currency !== "USDT" ||
        event.details?.accountingField !== "balData.USDT.eq") {
      fail("DEMO_DASHBOARD_EQUITY_EVENT_INVALID");
    }
    return { occurredAt: event.occurredAt, equityUsdt: event.equityUsdt };
  }).sort((a, b) => a.occurredAt - b.occurredAt);
  const latest = snapshots.at(-1) ?? null;
  const snapshotAgeMs = latest ? nowMs - latest.occurredAt : null;
  const equityFresh = Boolean(latest && latest.occurredAt <= nowMs &&
    snapshotAgeMs >= 0 && snapshotAgeMs <= maxEquitySnapshotAgeMs);
  const drawdown = calculateOkxDemoEquityDrawdown(snapshots);

  const pnlStatus = pnlReconciliation?.mode === "demo" &&
    pnlReconciliation.readOnly === true ? pnlReconciliation.status : "NOT_PROVIDED";
  const cashStatus = cashReconciliation?.mode === "demo" &&
    cashReconciliation.readOnly === true ? cashReconciliation.status : "NOT_PROVIDED";
  const billsStatus = billClassification?.mode === "demo" &&
    billClassification.readOnly === true ? billClassification.status : "NOT_PROVIDED";
  const paper = paperReport === null ? null : Object.freeze({
    reportType: paperReport.reportType ?? null,
    dataSource: paperReport.dataSource ?? null,
    asOfMs: paperReport.asOfMs ?? null,
    status: "SEPARATE_PAPER_LEDGER_NOT_MERGED_WITH_DEMO"
  });

  const attention = [];
  if (importIntegrity.status !== "PASS") attention.push("IMPORT_INTEGRITY_FAILED");
  if (importIntegrity.complete !== true) attention.push("IMPORT_HISTORY_INCOMPLETE");
  if (!equityFresh) attention.push(latest ? "EQUITY_SNAPSHOT_STALE" : "EQUITY_SNAPSHOT_MISSING");
  if (pnlStatus !== "MATCHED_NOT_PROOF_OF_COMPLETENESS") attention.push("PNL_RECONCILIATION_NOT_CONFIRMED");
  if (cashStatus !== "MATCHED_NOT_PROOF_OF_COMPLETENESS") attention.push("CASH_RECONCILIATION_NOT_CONFIRMED");
  if (billsStatus !== "CLASSIFIED_WITH_NO_PNL_IMPORT") attention.push("ACCOUNT_BILLS_REVIEW_REQUIRED");
  if (accountBillPnlReconciliation?.status !== "MATCHED_WITH_SOURCE_REFERENCES_NOT_PROOF_OF_COMPLETENESS" ||
      accountBillPnlReconciliation.unresolvedCount !== 0) {
    attention.push("ACCOUNT_BILL_PNL_SOURCE_RECONCILIATION_REQUIRED");
  }
  if (pnlCompletenessEvidence !== null) {
    if (pnlCompletenessEvidence?.riskEngineEligible !== false ||
        !Array.isArray(pnlCompletenessEvidence?.unresolved) ||
        pnlCompletenessEvidence.unresolved.length === 0) {
      attention.push("PNL_COMPLETENESS_EVIDENCE_INVALID");
    } else {
      attention.push("PNL_ACCOUNTING_SCOPE_UNPROVEN");
    }
  }

  return Object.freeze({
    reportType: "OKX_DEMO_PERFORMANCE_DASHBOARD",
    mode: "demo", readOnly: true, mutatesLedger: false,
    riskEngineEligible: false, orderExecution: false,
    asOfMs: nowMs,
    dataSources: Object.freeze({
      strategyLedger: "SQLITE_STRATEGY_LEDGER",
      equity: "OKX_DEMO_ACCOUNT_POSITION_RISK_USDT_EQ",
      paperTrading: paper?.dataSource ?? null
    }),
    performance: Object.freeze({
      realizedPnlUsdt, fillFeeFieldSumUsdt: feesUsdt,
      fundingBalanceChangeUsdt: fundingUsdt,
      importedPnlEventCount: pnlEvents.length,
      winRate: null, profitFactor: null,
      unavailableTradeMetricsReason: "DEMO_PNL_EVENTS_DO_NOT_CONTAIN_VERIFIED_CLOSED_LOT_MATCHING"
    }),
    equity: Object.freeze({
      latestEquityUsdt: latest?.equityUsdt ?? null,
      latestSnapshotAt: latest?.occurredAt ?? null,
      snapshotAgeMs, fresh: equityFresh,
      maxSnapshotAgeMs: maxEquitySnapshotAgeMs,
      ...drawdown
    }),
    reconciliation: Object.freeze({
      importIntegrity: importIntegrity.status,
      allImportStreamsComplete: importIntegrity.complete === true,
      pnl: pnlStatus, cashBalance: cashStatus, accountBills: billsStatus,
      pnlCompleteness: pnlCompletenessEvidence?.status ?? "NOT_PROVIDED",
      pnlCompletenessCoverage: pnlCompletenessEvidence?.coverage ?? null,
      accountBillPnlSources: accountBillPnlReconciliation?.status ?? "NOT_PROVIDED",
      accountBillPnlMatchedCount: accountBillPnlReconciliation?.matchedCount ?? 0,
      accountBillPnlUnresolvedCount: accountBillPnlReconciliation?.unresolvedCount ?? null,
      accountBillPnlMatchedByClassification: accountBillPnlReconciliation?.matchedByClassification ?? {},
      liquidationAdlPositionHistoryEvidence: accountBillPnlReconciliation?.positionHistoryEvidence ?? {},
      pnlCompletenessUnresolved: pnlCompletenessEvidence?.unresolved ?? ["PNL_COMPLETENESS_EVIDENCE_NOT_PROVIDED"]
    }),
    paperTrading: paper,
    attention: Object.freeze(attention),
    status: attention.length ? "ATTENTION_REQUIRED" : "RECONCILED_NOT_PROOF_OF_PROFITABILITY",
    limitations: Object.freeze([
      "Demo realized PnL is the sum of normalized fill net cash impact and signed funding balance changes; it is not a forecast or guarantee.",
      "Win Rate and Profit Factor remain unavailable until verified closed-lot matching is implemented for the exchange event stream.",
      "Drawdown uses observed USDT equity snapshots only; sparse snapshots can understate intraperiod drawdown.",
      "Cash-balance and PnL matches do not prove complete exchange history or profitability.",
      "Paper Trading metrics remain separate and are never merged into OKX Demo metrics.",
      "This dashboard is diagnostic only and cannot authorize orders or feed live execution."
    ])
  });
}
