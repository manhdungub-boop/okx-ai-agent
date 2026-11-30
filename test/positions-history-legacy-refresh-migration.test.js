import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";

const legacySchema = readFileSync(fileURLToPath(new URL("../migrations/006_positions_history_versions.sql", import.meta.url)), "utf8");

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "okx-legacy-refresh-migration-"));
  const filename = join(directory, "legacy.sqlite");
  const db = new DatabaseSync(filename);
  db.exec(legacySchema);
  return { directory, filename, db };
}

test("ledger startup migrates populated legacy refresh watermark without changing cash snapshots or audit", () => {
  const temp = setup();
  const db = temp.db;
  const stream = "okx_demo_positions_history:BTC-USDT-SWAP";
  db.prepare("INSERT INTO okx_demo_positions_history_versions (inst_id,pos_id,updated_at,raw_json) VALUES (?,?,?,?)")
    .run("BTC-USDT-SWAP", "pos-1", 1800000000000, JSON.stringify({ posId: "pos-1", uTime: "1800000000000" }));
  db.prepare("INSERT INTO okx_demo_positions_history_refresh_state (stream_key,high_water_u_time,updated_at,pages_committed,rows_committed) VALUES (?,?,?,?,?)")
    .run(stream, "1799999999000", 1800000001000, 7, 123);
  db.prepare("INSERT INTO okx_demo_positions_history_refresh_audit (stream_key,high_water_u_time,committed_at,page_rows,pages_committed,rows_committed) VALUES (?,?,?,?,?,?)")
    .run(stream, "1799999999000", 1800000001000, 12, 7, 123);
  db.close();

  let ledger = new SqliteStrategyLedger({ filename: temp.filename });
  const inspect = new DatabaseSync(temp.filename);
  const cycle = inspect.prepare("SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(stream);
  assert.equal(cycle.high_water_u_time, "1799999999000");
  assert.equal(cycle.last_successful_high_water_u_time, "1799999999000");
  assert.equal(cycle.updated_at, 1800000001000);
  assert.equal(cycle.pages_committed, 7);
  assert.equal(cycle.rows_committed, 123);
  assert.equal(cycle.status, "COMPLETE");
  assert.equal(cycle.target_high_water_u_time, null);
  assert.equal(inspect.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_refresh_audit").get().n, 1);
  assert.equal(inspect.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_versions").get().n, 1);

  // Cash-balance snapshot API/schema remains present and writable after migration.
  assert.deepEqual(ledger.getCashBalanceSnapshots(), []);
  ledger.appendCashBalanceSnapshot({
    snapshotId: "migration-cash-snapshot",
    occurredAt: 1800000002000,
    cashBalanceUsdt: 50,
    source: "OKX_DEMO_PRIVATE_REST",
    sourceRef: "demo-upgrade-test"
  });
  assert.equal(ledger.getCashBalanceSnapshots()[0].cashBalanceUsdt, 50);

  // The migrated successful watermark must be usable as the next immutable cycle target.
  const resumed = ledger.beginPositionsHistoryRefresh({
    streamKey: stream, targetHighWaterUTime: "1799999999000", startedAt: 1800000003000
  });
  assert.equal(resumed.status, "RUNNING");
  assert.equal(resumed.lastSuccessfulHighWaterUTime, "1799999999000");
  assert.equal(resumed.targetHighWaterUTime, "1799999999000");
  inspect.close();
  ledger.close();

  // Idempotent reopen must not overwrite a later cycle state.
  const reopen = new DatabaseSync(temp.filename);
  reopen.prepare("UPDATE okx_demo_positions_history_refresh_cycles SET status='HISTORY_GAP' WHERE stream_key=?").run(stream);
  reopen.close();
  ledger = new SqliteStrategyLedger({ filename: temp.filename });
  const verify = new DatabaseSync(temp.filename);
  assert.equal(verify.prepare("SELECT status FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(stream).status, "HISTORY_GAP");
  assert.equal(verify.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_refresh_cycles").get().n, 1);
  verify.close();
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("ledger startup does not infer a successful watermark from position versions alone", () => {
  const temp = setup();
  temp.db.prepare("INSERT INTO okx_demo_positions_history_versions (inst_id,pos_id,updated_at,raw_json) VALUES (?,?,?,?)")
    .run("ETH-USDT-SWAP", "eth-pos", 1800000000000, JSON.stringify({ posId: "eth-pos", uTime: "1800000000000" }));
  temp.db.close();
  const ledger = new SqliteStrategyLedger({ filename: temp.filename });
  const db = new DatabaseSync(temp.filename);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_refresh_cycles").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_versions").get().n, 1);
  db.close();
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});
