import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

test("Cloudflare config targets the isolated Demo Preview entry point", () => {
  assert.equal(config.name, "okx-ai-agent-preview");
  assert.equal(config.main, "src/okx-demo-worker-cloudflare.js");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});

test("Cloudflare config binds separate SQLite snapshot and execution ledgers", () => {
  assert.deepEqual(config.durable_objects?.bindings, [
    { name: "OKX_DEMO_LEDGER", class_name: "OkxDemoSnapshotLedger" },
    { name: "OKX_DEMO_EXECUTION_LEDGER", class_name: "OkxDemoExecutionLedger" }
  ]);
  assert.deepEqual(config.migrations, [
    { tag: "v1", new_sqlite_classes: ["OkxDemoSnapshotLedger"] },
    { tag: "v2", new_sqlite_classes: ["OkxDemoExecutionLedger"] }
  ]);
});

test("Cloudflare config explicitly removes all Cron triggers and has no public routes or secrets", () => {
  assert.deepEqual(config.triggers?.crons, []);
  assert.equal(config.routes, undefined);
  assert.equal(config.vars, undefined);
  assert.equal(config.secrets, undefined);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});
