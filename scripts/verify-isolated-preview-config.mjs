import assert from "node:assert/strict";
import fs from "node:fs";

const ACCOUNT_ID = "92cf091bbac8b4879ec65feb30b4715b";
const WORKER_NAME = "okx-ai-agent-preview-sub-diagnostic";
const EXPECTED_ORIGIN = `https://${WORKER_NAME}.manhdungub.workers.dev`;

const root = JSON.parse(fs.readFileSync("wrangler.jsonc", "utf8"));
const isolated = JSON.parse(fs.readFileSync("wrangler.isolated-preview.jsonc", "utf8"));

assert.deepEqual(root, isolated, "WRANGLER_CONFIGS_MUST_MATCH");
for (const [label, config] of [["root", root], ["isolated", isolated]]) {
  assert.equal(config.account_id, ACCOUNT_ID, `${label.toUpperCase()}_ACCOUNT_ID_MISMATCH`);
  assert.equal(config.name, WORKER_NAME, `${label.toUpperCase()}_WORKER_NAME_MISMATCH`);
  assert.notEqual(config.name, "okx-ai-agent-preview", "MUST_NOT_OVERWRITE_EXISTING_PREVIEW_WORKER");
  assert.equal(config.workers_dev, true, "WORKERS_DEV_REQUIRED");
  assert.equal(config.preview_urls, false, "PREVIEW_URLS_MUST_REMAIN_DISABLED");
  assert.equal(config.vars?.OKX_DEMO_MODE, "demo", "DEMO_MODE_REQUIRED");
  assert.equal(config.vars?.OKX_DEMO_EXECUTION_ENABLED, "false", "EXECUTION_MUST_REMAIN_DISABLED");
  assert.equal(config.vars?.OKX_DEMO_ORDER_WRITES_ENABLED, "false", "ORDER_WRITES_MUST_REMAIN_DISABLED");
  assert.equal(config.vars?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED, "false", "SUB_DIAGNOSTIC_MUST_REMAIN_DISABLED");
  assert.equal(config.vars?.OKX_DEMO_PREVIEW_ORIGIN, EXPECTED_ORIGIN, "PREVIEW_ORIGIN_MISMATCH");
  assert.deepEqual(config.previews?.vars, {
    OKX_DEMO_MODE: "demo",
    OKX_DEMO_EXECUTION_ENABLED: "false",
    OKX_DEMO_ORDER_WRITES_ENABLED: "false",
    OKX_DEMO_EXECUTION_SCOPE_ID: "okx-demo-preview-v1",
    OKX_DEMO_OAUTH_SCOPE_ID: "okx-demo-preview-oauth-v1",
    GOOGLE_REVIEWER_SUBJECTS: "cloudflare-access-owner",
    OKX_DEMO_ACCESS_REVIEWER_SUBJECT: "cloudflare-access-owner",
    OKX_DEMO_ACCESS_REVIEWER_EMAIL: "manhdungub@gmail.com",
    GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED: "false"
  }, "PREVIEW_VARS_MISMATCH");
  assert.deepEqual(config.triggers, { crons: [] }, "CRON_MUST_REMAIN_DISABLED");
  const serialized = JSON.stringify(config.vars);
  assert.doesNotMatch(serialized, /API_KEY|SECRET_KEY|PASSPHRASE|CLIENT_SECRET/i, "SECRETS_MUST_NOT_BE_STORED_IN_WRANGLER_VARS");
}
console.log("PASS: isolated Preview config targets account 92cf, unique Worker, Demo-only, all writes/diagnostics disabled, no Cron, and no secrets in plain vars.");
