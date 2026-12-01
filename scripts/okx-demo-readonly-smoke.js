import { createOkxDemoReadOnlyAccountClient } from "../src/okx-demo-readonly-account-client.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { createOkxDemoSnapshotScheduler } from "../src/okx-demo-snapshot-scheduler.js";

const credentials = {
  mode: "demo",
  apiKey: process.env.OKX_DEMO_API_KEY,
  secretKey: process.env.OKX_DEMO_SECRET_KEY,
  passphrase: process.env.OKX_DEMO_PASSPHRASE,
};

const ALLOWED_INSTRUMENTS = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];

let ledger;
let tempDirectory;

function safeFail(error) {
  const rawCode = String(error?.message ?? "");
  const failureCode = /^[A-Z0-9_]{1,96}$/.test(rawCode) ? rawCode : "UNCLASSIFIED_FAILURE";
  const httpStatus = Number.isInteger(error?.statusCode) ? error.statusCode : null;
  const apiCode = typeof error?.apiCode === "string" && /^\\d{1,8}$/.test(error.apiCode)
    ? error.apiCode : null;
  console.error(JSON.stringify({
    status: "failed",
    failureCode,
    httpStatus,
    apiCode,
    credentialsPrinted: false
  }));
  process.exitCode = 1;
}

function assertReadOnlyDemoResult(result) {
  if (result?.source !== "OKX_DEMO_PRIVATE_REST" ||
      result?.mode !== "demo" || result?.readOnly !== true ||
      !Array.isArray(result?.data)) {
    throw new Error("UNTRUSTED_RESPONSE");
  }
}

try {
  const client = createOkxDemoReadOnlyAccountClient(credentials);
  const [balance, positions, config, accountPositionRisk, leverageResults] = await Promise.all([
    client.getBalance(),
    client.getPositions(),
    client.getAccountConfig(),
    client.getAccountPositionRisk(),
    Promise.all(ALLOWED_INSTRUMENTS.map(instId => client.getLeverageInfo(instId))),
  ]);

  for (const result of [balance, positions, config, accountPositionRisk, ...leverageResults]) {
    assertReadOnlyDemoResult(result);
  }

  const account = config.data[0];
  if (!account || typeof account.posMode !== "string") {
    throw new Error("ACCOUNT_CONFIG_INVALID");
  }

  const balanceDetails = balance.data[0]?.details;
  if (!Array.isArray(balanceDetails)) {
    throw new Error("BALANCE_INVALID");
  }

  const riskSnapshot = accountPositionRisk.data[0];
  const snapshotTimestamp = Number(riskSnapshot?.ts);
  const snapshotAgeMs = Date.now() - snapshotTimestamp;
  if (!Array.isArray(riskSnapshot?.balData) ||
      !Array.isArray(riskSnapshot?.posData) ||
      !Number.isFinite(snapshotTimestamp) ||
      snapshotAgeMs < 0) {
    throw new Error("ACCOUNT_POSITION_RISK_SNAPSHOT_INVALID_OR_STALE");
  }

  const leverageRows = leverageResults.flatMap(result => result.data);
  if (leverageRows.length === 0 ||
      leverageRows.some(row =>
        !ALLOWED_INSTRUMENTS.includes(row?.instId) ||
        row?.mgnMode !== "isolated" ||
        !["long", "short", "net"].includes(row?.posSide) ||
        !Number.isFinite(Number(row?.lever)) ||
        Number(row.lever) < 1
      )) {
    throw new Error("LEVERAGE_INFO_INVALID");
  }

  tempDirectory = mkdtempSync(join(tmpdir(), "okx-demo-readonly-smoke-"));
  ledger = new SqliteStrategyLedger({ filename: join(tempDirectory, "strategy.sqlite") });
  const scheduler = createOkxDemoSnapshotScheduler({
    mode: "demo", accountClient: client, ledger,
    clock: () => Date.now(), intervalMs: 60_000
  });
  const snapshotSync = await scheduler.runDue();
  const equitySnapshotCount = ledger.getEvents({ eventType: "equity_snapshot" }).length;
  const cashSnapshotCount = ledger.getCashBalanceSnapshots().length;
  if (snapshotSync.status !== "CAPTURE_ATTEMPTED" ||
      snapshotSync.sync?.equity?.status !== "CAPTURED" ||
      snapshotSync.sync?.cashBalance?.status !== "CAPTURED" ||
      equitySnapshotCount !== 1 || cashSnapshotCount !== 1) {
    console.error(JSON.stringify({
      status: "snapshot_sync_failed",
      equityStatus: snapshotSync.sync?.equity?.status ?? "MISSING",
      equityErrorCode: snapshotSync.sync?.equity?.errorCode ?? null,
      cashBalanceStatus: snapshotSync.sync?.cashBalance?.status ?? "MISSING",
      cashBalanceErrorCode: snapshotSync.sync?.cashBalance?.errorCode ?? null,
      equitySnapshotCount, cashSnapshotCount,
      credentialsPrinted: false
    }));
    throw new Error("DEMO_SNAPSHOT_SYNC_FAILED");
  }

  console.log(JSON.stringify({
    status: "connected_read_only",
    mode: "demo",
    readOnly: true,
    futuresPositionMode: account.posMode,
    balanceCurrencyCount: balanceDetails.length,
    openPositionCount: positions.data.filter(row => Number(row?.pos) !== 0).length,
    accountRiskBalanceRowCount: riskSnapshot.balData.length,
    accountRiskPositionRowCount: riskSnapshot.posData.length,
    accountRiskSnapshotAgeMs: snapshotAgeMs,
    leverageInstrumentCount: new Set(leverageRows.map(row => row.instId)).size,
    leverageConfigRowCount: leverageRows.length,
    snapshotSyncStatus: snapshotSync.status,
    persistedEquitySnapshotCount: equitySnapshotCount,
    persistedCashBalanceSnapshotCount: cashSnapshotCount,
    checkedEndpoints: [
      "account/balance",
      "account/positions",
      "account/config",
      "account/account-position-risk",
      "account/leverage-info",
      "account/balance (snapshot sync)",
      "account/account-position-risk (snapshot sync)",
    ],
  }));
} catch (error) {
  safeFail(error);
} finally {
  ledger?.close();
  if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });
}
