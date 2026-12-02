import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoPnlHistory } from "../src/okx-demo-history-importer.js";
import { syncOkxDemoPositionsHistory } from "../src/okx-demo-position-history-importer.js";
import { reconcileOkxDemoPnlFromPersistentLedger } from "../src/okx-demo-pnl-reconciliation.js";

const SOURCE = "OKX_DEMO_PRIVATE_REST";
const envelope = data => ({ source: SOURCE, mode: "demo", readOnly: true, data });
const fill = {
  instType: "SWAP", instId: "BTC-USDT-SWAP", billId: "9001",
  tradeId: "trade-9001", fillTime: "1799999999000", fillPnl: "1.5",
  fee: "-0.1", feeCcy: "USDT", subType: "5", posSide: "long"
};
const funding = {
  instType: "SWAP", instId: "BTC-USDT-SWAP", ccy: "USDT",
  mgnMode: "isolated", type: "8", subType: "173", billId: "8001",
  ts: "1799999998000", balChg: "-0.05", pnl: "-0.05"
};
const position = {
  instType: "SWAP", instId: "BTC-USDT-SWAP", mgnMode: "isolated",
  posId: "position-1", uTime: "1799999997000", pnl: "1.5",
  fee: "-0.1", fundingFee: "-0.05", liqPenalty: "0",
  settledPnl: "", realizedPnl: "1.35", type: "3"
};

test("Demo fills and funding reconcile against persisted position history without touching Paper Trading", async () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-demo-reconcile-"));
  const filename = join(directory, "strategy.sqlite");
  let ledger = new SqliteStrategyLedger({ filename });
  const calls = [];
  const accountClient = {
    async getFillsHistory({ instId, limit, after }) {
      calls.push({ endpoint: "fills", instId, limit, after });
      if (after !== undefined) return envelope([]);
      return envelope([instId === "BTC-USDT-SWAP" ? fill : { ...fill, instId, billId: "7001", tradeId: "trade-7001" }]);
    },
    async getFundingBillsHistory({ instId, limit, after }) {
      calls.push({ endpoint: "funding", instId, limit, after });
      if (after !== undefined) return envelope([]);
      return envelope([instId === "BTC-USDT-SWAP" ? funding : { ...funding, instId, billId: "6001" }]);
    },
    async getPositionsHistory({ instId, limit, after }) {
      calls.push({ endpoint: "positions", instId, limit, after });
      return envelope(instId === "BTC-USDT-SWAP" && after === undefined ? [position] : []);
    }
  };

  try {
    const pnlImport = await syncOkxDemoPnlHistory({
      mode: "demo", accountClient, ledger, limit: 10,
      maxPagesPerStream: 2, instruments: ["BTC-USDT-SWAP"], clock: () => 1800000000000
    });
    assert.equal(pnlImport.complete, true);

    for (const instId of ["BTC-USDT-SWAP", "ETH-USDT-SWAP"]) {
      const historyImport = await syncOkxDemoPositionsHistory({
        mode: "demo", accountClient, ledger, instId, limit: 10,
        maxPagesPerRun: 2, clock: () => 1800000000001
      });
      assert.equal(historyImport.complete, true);
    }

    const report = reconcileOkxDemoPnlFromPersistentLedger({
      mode: "demo", ledger, windowStart: 1799999990000,
      windowEnd: 1800000000000, toleranceUsdt: 0.000001
    });
    assert.equal(report.status, "HISTORY_INCOMPLETE");
    assert.equal(report.positionsHistoryComplete, false);
    assert.equal(report.pnlImportComplete, true);
    assert.equal(report.riskEngineEligible, false);
    assert.equal(report.instruments[0].exchangeRealizedPnlUsdt, 1.35);
    assert.equal(report.instruments[0].importedFillUsdt, 1.4);
    assert.equal(report.instruments[0].importedFundingUsdt, -0.05);
    assert.ok(Math.abs(report.instruments[0].differenceUsdt) < 1e-12);
    assert.equal(ledger.getEvents({ eventType: "realized_pnl" }).length, 4);
    assert.equal(ledger.getPaperPortfolio, undefined);
    assert.equal(calls.every(call => call.limit === 10), true);
    assert.equal(calls.some(call => call.after !== undefined), false);

    ledger.close();
    ledger = new SqliteStrategyLedger({ filename });
    const reopened = reconcileOkxDemoPnlFromPersistentLedger({
      mode: "demo", ledger, windowStart: 1799999990000,
      windowEnd: 1800000000000, toleranceUsdt: 0.000001
    });
    assert.equal(reopened.status, "HISTORY_INCOMPLETE");
    assert.equal(reopened.instruments[0].importedEventCount, 2);
    assert.equal(reopened.positionsHistoryCheckpoints.length, 2);
  } finally {
    ledger.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
