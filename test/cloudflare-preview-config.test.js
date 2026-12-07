import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

test("Cloudflare config targets the isolated Demo Preview entry point behind Access", () => {
  assert.equal(config.name, "okx-ai-agent-preview");
  assert.equal(config.account_id, "92cf091bbac8b4879ec65feb30b4715b");
  assert.equal(config.main, "src/okx-demo-worker-cloudflare.js");
  assert.equal(config.workers_dev, true);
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

test("Cloudflare config has no Cron, route or secret and keeps Demo execution disabled", () => {
  assert.deepEqual(config.triggers?.crons, []);
  assert.equal(config.routes, undefined);
  assert.equal(config.secrets, undefined);
  assert.equal(config.vars?.OKX_DEMO_MODE, "demo");
  assert.equal(config.vars?.OKX_DEMO_EXECUTION_ENABLED, "false");
  assert.equal(config.vars?.OKX_DEMO_ORDER_WRITES_ENABLED, "false");
  assert.equal(config.vars?.OKX_DEMO_READONLY_DIAGNOSTICS_ENABLED, "false");
  assert.equal(config.vars?.GOOGLE_REVIEWER_SUBJECTS, "cloudflare-access-owner");
  assert.equal(config.vars?.OKX_DEMO_ACCESS_REVIEWER_SUBJECT, "cloudflare-access-owner");
  assert.equal(config.vars?.OKX_DEMO_ACCESS_REVIEWER_EMAIL, "manhdungub@gmail.com");
  assert.equal(config.preview_urls, false);
  assert.equal(config.previews?.vars?.OKX_DEMO_READONLY_DIAGNOSTICS_ENABLED, "false");
});
