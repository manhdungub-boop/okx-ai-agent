import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OkxDemoAccountBillsArchiveStore, createOkxDemoAccountBillsArchiveStoreRpcClass } from "../src/okx-demo-account-bills-archive-durable-object.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  const sql = { exec(query, ...bindings) {
    const statement = db.prepare(query);
    if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return { toArray: () => statement.all(...bindings) };
    statement.run(...bindings); return { toArray: () => [] };
  }};
  const storage = { sql, transactionSync(callback) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = callback(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }};
  return { store: new OkxDemoAccountBillsArchiveStore({ storage }), db };
}
const NOW = Date.UTC(2026, 10, 30);
const records = [
  { billId: "900", ts: "1720000000000", type: "2", subType: "1", balChg: "-0.1", ccy: "USDT" },
  { billId: "899", ts: "1720000000001", type: "2", subType: "1", balChg: "0.2", ccy: "USDT" }
];
const hash = "a".repeat(64);

test("archive workflow state is durable and refuses expiring URLs", () => {
  const { store, db } = setup();
  try {
    const state = { year: 2024, quarter: "Q3", type: null, state: "GENERATING", updatedAt: NOW };
    assert.equal(store.save(state), true);
    assert.deepEqual(store.get({ year: 2024, quarter: "Q3" }), state);
    assert.throws(() => store.save({ ...state, fileHref: "https://archive.okx.com/a.csv" }),
      /ARCHIVE_STATE_INVALID_OR_CONTAINS_EPHEMERAL_URL/);
  } finally { db.close(); }
});

test("daily archive request quota is atomic and capped at twelve", () => {
  const { store, db } = setup();
  try {
    for (let i = 0; i < 12; i += 1) assert.equal(store.claimDailyRequest({ now: NOW + i, maxRequests: 12 }), true);
    assert.equal(store.claimDailyRequest({ now: NOW + 13, maxRequests: 12 }), false);
    assert.equal(store.claimDailyRequest({ now: NOW + 86400000, maxRequests: 12 }), true);
  } finally { db.close(); }
});

test("validated archive rows and checkpoint commit atomically and idempotently", () => {
  const { store, db } = setup();
  try {
    const result = store.importValidatedArchive({ year: 2024, quarter: "Q3", sha256: hash, records, now: NOW });
    assert.equal(result.staged, true);
    assert.equal(result.rowCount, 2);
    assert.equal(result.novelRowCount, 2);
    assert.equal(result.importedToTradingLedger, false);
    assert.equal(result.riskEngineEligible, false);
    assert.equal(store.getArchiveImport({ year: 2024, quarter: "Q3" }).sha256, hash);
    assert.equal(store.importValidatedArchive({ year: 2024, quarter: "Q3", sha256: hash, records, now: NOW + 1 }).duplicate, true);
    assert.throws(() => store.importValidatedArchive({ year: 2024, quarter: "Q3", sha256: "b".repeat(64), records, now: NOW + 2 }),
      /ARCHIVE_IMPORT_TARGET_ALREADY_COMMITTED/);
  } finally { db.close(); }
});

test("conflicting bill overlap rolls back all rows and archive checkpoint", () => {
  const { store, db } = setup();
  try {
    store.importValidatedArchive({ year: 2024, quarter: "Q3", sha256: hash, records: [records[0]], now: NOW });
    const other = [
      { billId: "901", ts: "1728000000000", type: "2", subType: "1", balChg: "0.3", ccy: "USDT" },
      { billId: "900", ts: "1728000000001", type: "2", subType: "1", balChg: "-9", ccy: "USDT" }
    ];
    assert.throws(() => store.importValidatedArchive({ year: 2024, quarter: "Q4", sha256: "b".repeat(64), records: other, now: NOW + 1 }),
      /ARCHIVE_OVERLAP_BILL_CONFLICT/);
    assert.equal(store.getArchiveImport({ year: 2024, quarter: "Q4" }), null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_archive_rows").get().n, 1);
  } finally { db.close(); }
});

test("archive store RPC exposes only explicit storage operations", () => {
  class Base { constructor(ctx) { this.ctx = ctx; } }
  const Rpc = createOkxDemoAccountBillsArchiveStoreRpcClass(Base);
  const { store, db } = setup();
  try {
    const rpc = new Rpc(store.ctx, {});
    assert.equal(typeof rpc.claimDailyRequest, "function");
    assert.equal(typeof rpc.importValidatedArchive, "function");
  } finally { db.close(); }
});


test("USDT archive store rejects rows denominated in another currency", () => {
  const { store, db } = setup();
  try {
    const nonUsdt = [{ ...records[0], ccy: "BTC" }];
    assert.throws(() => store.importValidatedArchive({
      year: 2024, quarter: "Q3", sha256: hash, records: nonUsdt, now: NOW
    }), /ARCHIVE_IMPORT_RECORD_INVALID/);
    assert.equal(store.getArchiveImport({ year: 2024, quarter: "Q3" }), null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_archive_rows").get().n, 0);
  } finally { db.close(); }
});


test("archive target type must be a numeric OKX type code", () => {
  const { store, db } = setup();
  try {
    assert.throws(() => store.get({ year: 2024, quarter: "Q3", type: "not-a-type" }),
      /INVALID_ARCHIVE_TARGET/);
    assert.throws(() => store.get({ year: 2024, quarter: "Q3", type: "2,,3" }),
      /INVALID_ARCHIVE_TARGET/);
    assert.equal(store.get({ year: 2024, quarter: "Q3", type: "2" }), null);
    assert.equal(store.get({ year: 2024, quarter: "Q3", type: "2,3" }), null);
  } finally { db.close(); }
});
