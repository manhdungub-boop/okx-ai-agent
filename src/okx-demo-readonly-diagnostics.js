const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const JSON_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer"
});

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extra }
  });
}

function validTaggedRead(value) {
  return value?.mode === "demo" &&
    value.readOnly === true &&
    value.source === "OKX_DEMO_PRIVATE_REST" &&
    Array.isArray(value.data);
}

/**
 * Reviewer-authenticated, GET-only diagnostics.
 * The handler deliberately returns health metadata, never account balances,
 * position sizes, credentials, signatures, or raw exchange payloads.
 */
export function createOkxDemoReadOnlyDiagnosticsHandler({
  enabled = false,
  authenticateRequest,
  accountClient,
  clock = () => Date.now()
} = {}) {
  return async function handleReadOnlyDiagnostics(request) {
    if (enabled !== true) return new Response("Not Found", {
      status: 404, headers: { "cache-control": "no-store" }
    });
    if (request?.method !== "GET") {
      return json(405, { error: "METHOD_NOT_ALLOWED" }, { allow: "GET" });
    }
    if (typeof authenticateRequest !== "function" ||
        typeof clock !== "function" ||
        !accountClient ||
        !["getBalance", "getPositions", "getAccountPositionRisk", "getAccountConfig"]
          .every(name => typeof accountClient[name] === "function")) {
      return json(503, { error: "DIAGNOSTICS_UNAVAILABLE" });
    }

    let reviewer;
    try {
      reviewer = await authenticateRequest(request);
    } catch {
      reviewer = null;
    }
    if (!reviewer || typeof reviewer.subject !== "string" ||
        !reviewer.subject.trim() || !Array.isArray(reviewer.roles) ||
        !reviewer.roles.includes("reviewer")) {
      return json(401, { error: "REVIEWER_AUTHENTICATION_REQUIRED" });
    }

    try {
      const [balance, positions, accountPositionRisk, accountConfig] = await Promise.all([
        accountClient.getBalance(),
        accountClient.getPositions(),
        accountClient.getAccountPositionRisk(),
        accountClient.getAccountConfig()
      ]);
      if (![balance, positions, accountPositionRisk, accountConfig].every(validTaggedRead) ||
          balance.data.length !== 1 || accountPositionRisk.data.length !== 1 ||
          accountConfig.data.length !== 1) {
        throw new Error("UNTRUSTED_DEMO_ACCOUNT_RESPONSE");
      }

      const rows = positions.data;
      if (rows.some(row => !row || row.instType !== "SWAP" ||
          !ALLOWED_INSTRUMENTS.has(row.instId))) {
        throw new Error("POSITIONS_RESPONSE_INVALID");
      }
      const risk = accountPositionRisk.data[0];
      const timestamp = Number(risk.ts);
      const now = clock();
      if (!Number.isSafeInteger(now) || now <= 0 ||
          !Number.isSafeInteger(timestamp) || timestamp <= 0 ||
          timestamp > now || now - timestamp > 30000 ||
          !Array.isArray(risk.posData) || !Array.isArray(risk.balData)) {
        throw new Error("ACCOUNT_SNAPSHOT_STALE_OR_INVALID");
      }
      const config = accountConfig.data[0];
      if (!config || !["net_mode", "long_short_mode"].includes(config.posMode)) {
        throw new Error("ACCOUNT_CONFIG_INVALID");
      }

      return json(200, {
        status: "OK",
        mode: "demo",
        readOnly: true,
        orderExecution: false,
        checkedAt: now,
        checks: {
          balanceRead: "ok",
          positionsRead: "ok",
          accountPositionRiskRead: "ok",
          accountConfigRead: "ok"
        },
        positions: {
          count: rows.length,
          instruments: [...new Set(rows.map(row => row.instId))].sort()
        },
        account: { positionMode: config.posMode },
        snapshotAgeMs: now - timestamp
      });
    } catch {
      // Fixed marker only. Never log exception text or exchange response data.
      console.error("OKX_DEMO_READONLY_DIAGNOSTICS_FAILED");
      return json(503, { error: "DEMO_ACCOUNT_READ_FAILED" });
    }
  };
}
