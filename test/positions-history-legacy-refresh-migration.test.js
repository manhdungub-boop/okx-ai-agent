import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const migration = readFileSync(fileURLToPath(new URL("../migrations/010_positions_history_refresh_legacy_state.sql", import.meta.url)), "utf8");
const legacySchema = readFileSync(fileURLToPath(new URL("../migrations/006_positions_history_versions.sql", import.meta.url)), "utf8");

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "okx-legacy-refresh-migration-"));
  const filename = join(directory, "legacy.sqlite");
  const db = new DatabaseSync(filename);
  db.exec(legacySchema);
  return { directory, filename, db };
}

test("copies populated legacy refresh watermark into a completed cycle without changing legacy audit", () => {
  const temp = setup();
  const db = temp.db;
  const stream = "okx_demo_positions_history:BTC-USDT-SWAP";
  db.prepare("INSERT INTO okx_demo_positions_history_versions (inst_id,pos_id,updated_at,raw_json) VALUES (?,?,?,?)")
    .run("BTC-USDT-SWAP", "pos-1", 1800000000000, JSON.stringify({ posId: "pos-1", uTime: "1800000000000" }));
  db.prepare("INSERT INTO okx_demo_positions_history_refresh_state (stream_key,high_water_u_time,updated_at,pages_committed,rows_committed) VALUES (?,?,?,?,?)")
    .run(stream, "1799999999000", 1800000001000, 7, 123);
  db.prepare("INSERT INTO okx_demo_positions_history_refresh_audit (stream_key,high_water_u_time,committed_at,page_rows,pages_committed,rows_committed) VALUES (?,?,?,?,?,?)")
    .run(stream, "1799999999000", 1800000001000, 12, 7, 123);

  db.exec(migration);
  const cycle = db.prepare("SELECT * FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(stream);
  assert.equal(cycle.high_water_u_time, "1799999999000");
  assert.equal(cycle.last_successful_high_water_u_time, "1799999999000");
  assert.equal(cycle.updated_at, 1800000001000);
  assert.equal(cycle.pages_committed, 7);
  assert.equal(cycle.rows_committed, 123);
  assert.equal(cycle.status, "COMPLETE");
  assert.equal(cycle.target_high_water_u_time, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_refresh_audit").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_versions").get().n, 1);

  // Re-running the migration must not overwrite a newer cycle or duplicate rows.
  db.prepare("UPDATE okx_demo_positions_history_refresh_cycles SET status='HISTORY_GAP' WHERE stream_key=?").run(stream);
  db.exec(migration);
  assert.equal(db.prepare("SELECT status FROM okx_demo_positions_history_refresh_cycles WHERE stream_key=?").get(stream).status, "HISTORY_GAP");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_refresh_cycles").get().n, 1);

  db.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("creates an empty refresh-cycle table when there is no legacy watermark and does not guess from versions", () => {
  const temp = setup();
  const db = temp.db;
  db.prepare("INSERT INTO okx_demo_positions_history_versions (inst_id,pos_id,updated_at,raw_json) VALUES (?,?,?,?)")
    .run("ETH-USDT-SWAP", "eth-pos", 1800000000000, JSON.stringify({ posId: "eth-pos", uTime: "1800000000000" }));
  db.exec(migration);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_refresh_cycles").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM okx_demo_positions_history_versions").get().n, 1);
  db.close();
  rmSync(temp.directory, { recursive: true, force: true });
});
