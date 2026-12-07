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
  assert.equal(config.vars?.GOOGLE_REVIEWER_SUBJECTS, "cloudflare-access-owner");
  assert.equal(config.vars?.OKX_DEMO_ACCESS_REVIEWER_SUBJECT, "cloudflare-access-owner");
  assert.equal(config.preview_urls, false);
});

const isolatedConfig = JSON.parse(await readFile(new URL("../wrangler.isolated-preview.jsonc", import.meta.url), "utf8"));

test("isolated OKX Preview config targets only the dedicated account and its workers.dev origin", () => {
  assert.equal(isolatedConfig.name, "okx-ai-agent-preview");
  assert.equal(isolatedConfig.account_id, "859ef7c124fc1dd9bdd0e38d70ee10c9");
  assert.equal(isolatedConfig.vars?.OKX_DEMO_PREVIEW_ORIGIN, "https://okx-ai-agent-preview.okx-ai-agent-preview.workers.dev");
  assert.equal(isolatedConfig.workers_dev, true);
  assert.equal(isolatedConfig.preview_urls, false);
});

test("isolated OKX Preview config remains inert and has no scheduled execution", () => {
  assert.equal(isolatedConfig.vars?.OKX_DEMO_MODE, "demo");
  assert.equal(isolatedConfig.vars?.OKX_DEMO_EXECUTION_ENABLED, "false");
  assert.equal(isolatedConfig.vars?.OKX_DEMO_ORDER_WRITES_ENABLED, "false");
  assert.equal(isolatedConfig.vars?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED, "false");
  assert.deepEqual(isolatedConfig.triggers?.crons, []);
  assert.equal(isolatedConfig.routes, undefined);
  assert.equal(isolatedConfig.secrets, undefined);
});
const diagnosticConfig = JSON.parse(await readFile(new URL("../wrangler.isolated-preview-diagnostic.jsonc", import.meta.url), "utf8"));
const deployWorkflow = await readFile(new URL("../.github/workflows/okx-preview-deploy.yml", import.meta.url), "utf8");

test("isolated Preview configs do not commit reviewer identity values", () => {
  for (const candidate of [isolatedConfig, diagnosticConfig]) {
    assert.equal(candidate.vars?.GOOGLE_REVIEWER_SUBJECTS, undefined);
    assert.equal(candidate.vars?.OKX_DEMO_ACCESS_REVIEWER_SUBJECT, undefined);
    assert.equal(candidate.vars?.OKX_DEMO_ACCESS_REVIEWER_EMAIL, undefined);
    assert.equal(candidate.vars?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED, "false");
    assert.equal(candidate.vars?.OKX_DEMO_EXECUTION_ENABLED, "false");
    assert.equal(candidate.vars?.OKX_DEMO_ORDER_WRITES_ENABLED, "false");
  }
});

test("isolated Preview deployment sources reviewer subject from protected environment secret", () => {
  assert.match(deployWorkflow, /secrets\.OKX_PREVIEW_GOOGLE_REVIEWER_SUB/);
  assert.match(deployWorkflow, /config\.vars\.GOOGLE_REVIEWER_SUBJECTS\s*=\s*subject/);
  assert.match(deployWorkflow, /PROTECTED_REVIEWER_SUBJECT_CONFIG_READY/);
});
