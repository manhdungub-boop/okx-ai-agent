const SOURCE = "OKX_DEMO_PRIVATE_REST";
function fail(code) { throw new Error(code); }

/**
 * Appends a timestamped USDT equity snapshot from OKX's atomic account/
 * position-risk response. It never substitutes USD totalEq for USDT eq.
 */
export async function syncOkxDemoEquitySnapshot({
  mode, accountClient, ledger, clock = () => Date.now(), maxAgeMs = 5000
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!accountClient || typeof accountClient.getAccountPositionRisk !== "function" ||
      !ledger || typeof ledger.appendEquitySnapshot !== "function") {
    fail("EQUITY_SNAPSHOT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function" || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0) {
    fail("INVALID_EQUITY_SNAPSHOT_CONFIGURATION");
  }
  const now = clock();
  if (!Number.isSafeInteger(now) || now < 0) fail("INVALID_EQUITY_SNAPSHOT_CLOCK");

  const response = await accountClient.getAccountPositionRisk();
  if (!response || response.source !== SOURCE || response.mode !== "demo" ||
      response.readOnly !== true || !Array.isArray(response.data) ||
      response.data.length !== 1) fail("UNTRUSTED_EQUITY_SNAPSHOT");
  const snapshot = response.data[0];
  if (!snapshot || typeof snapshot.ts !== "string" || !/^\d{13}$/.test(snapshot.ts) ||
      !Array.isArray(snapshot.balData) || !Array.isArray(snapshot.posData)) {
    fail("OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID");
  }
  const occurredAt = Number(snapshot.ts);
  if (!Number.isSafeInteger(occurredAt) || occurredAt <= 0 ||
      occurredAt > now || now - occurredAt > maxAgeMs) {
    fail("EQUITY_SNAPSHOT_STALE");
  }
  const rows = snapshot.balData.filter(row => row && row.ccy === "USDT");
  if (rows.length !== 1 || typeof rows[0].eq !== "string" || !rows[0].eq.trim()) {
    fail("USDT_EQUITY_MISSING_OR_AMBIGUOUS");
  }
  const equityUsdt = Number(rows[0].eq);
  if (!Number.isFinite(equityUsdt) || equityUsdt <= 0) fail("USDT_EQUITY_INVALID");

  return ledger.appendEquitySnapshot({
    eventId: `okx_demo_equity:${occurredAt}`,
    occurredAt,
    equityUsdt,
    source: "okx_demo_account_position_risk",
    sourceRef: String(occurredAt),
    details: Object.freeze({
      currency: "USDT",
      accountSnapshotTimestamp: occurredAt,
      accountingField: "balData.USDT.eq",
      totalEqIgnored: true
    })
  });
}
