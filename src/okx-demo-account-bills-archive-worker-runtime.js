import { createOkxDemoAccountBillsArchiveWorkerClient } from "./okx-demo-account-bills-archive-worker-client.js";
import { runOkxDemoAccountBillsArchiveWorkflow } from "./okx-demo-account-bills-archive-workflow.js";
import { downloadOkxDemoAccountBillsArchive } from "./okx-demo-account-bills-archive-downloader.js";
import { validateOkxDemoAccountBillsArchive } from "./okx-demo-account-bills-history-archive-worker.js";

const ARCHIVE_OBJECT_NAME = "okx-demo-quarterly-account-bills-archive";
function fail(code) { throw new Error(code); }

function getAllowedHosts(value) {
  let hosts = value;
  if (typeof hosts === "string") {
    try { hosts = JSON.parse(hosts); } catch { fail("ARCHIVE_DOWNLOAD_HOST_ALLOWLIST_REQUIRED"); }
  }
  if (!Array.isArray(hosts) || hosts.length === 0 ||
      hosts.some(host => typeof host !== "string" || host !== host.toLowerCase() ||
        !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) ||
      new Set(hosts).size !== hosts.length) fail("ARCHIVE_DOWNLOAD_HOST_ALLOWLIST_REQUIRED");
  return Object.freeze([...hosts]);
}

/** Explicit Demo-only runtime; archive staging remains isolated from trading/PnL. */
export function createOkxDemoAccountBillsArchiveRuntime(env, {
  fetchImpl = globalThis.fetch, cryptoProvider = globalThis.crypto,
  clock = () => Date.now()
} = {}) {
  if (!env || env.OKX_DEMO_MODE !== "demo") fail("DEMO_MODE_REQUIRED");
  // Fail before Durable Object access when any Preview secret is absent.
  for (const name of ["OKX_DEMO_API_KEY", "OKX_DEMO_SECRET_KEY", "OKX_DEMO_PASSPHRASE"]) {
    if (typeof env[name] !== "string" || !env[name].trim()) fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  // Validate non-secret configuration before any Durable Object namespace RPC.
  const allowedDownloadHosts = getAllowedHosts(env.OKX_DEMO_ARCHIVE_DOWNLOAD_HOSTS);
  const namespace = env.OKX_DEMO_ACCOUNT_BILLS_ARCHIVE;
  if (!namespace || typeof namespace.idFromName !== "function" || typeof namespace.get !== "function") {
    fail("ARCHIVE_DURABLE_OBJECT_BINDING_REQUIRED");
  }
  const id = namespace.idFromName(ARCHIVE_OBJECT_NAME);
  const stub = namespace.get(id);
  for (const method of ["get", "save", "claimDailyRequest", "importValidatedArchive", "getArchiveImport"]) {
    if (typeof stub?.[method] !== "function") fail("ARCHIVE_DURABLE_OBJECT_RPC_INCOMPLETE");
  }
  const stateStore = Object.freeze({
    get: input => stub.get(input),
    save: input => stub.save(input),
    claimDailyRequest: input => stub.claimDailyRequest(input)
  });
  const accountClient = createOkxDemoAccountBillsArchiveWorkerClient({
    mode: "demo", apiKey: env.OKX_DEMO_API_KEY,
    secretKey: env.OKX_DEMO_SECRET_KEY, passphrase: env.OKX_DEMO_PASSPHRASE,
    fetchImpl, cryptoProvider, clock
  });
  const run = input => runOkxDemoAccountBillsArchiveWorkflow({
    ...input, mode: "demo", accountClient, stateStore, clock
  });
  async function checkAndStage({ year, quarter, type } = {}) {
    const result = await run({ year, quarter, type, action: "check" });
    if (result.waiting || result.state !== "READY") return result;
    const existing = await stub.getArchiveImport({ year, quarter, type: type ?? null });
    if (existing) return Object.freeze({ mode: "demo", readOnly: true, state: "STAGED",
      ...existing, duplicate: true });
    const downloaded = await downloadOkxDemoAccountBillsArchive({
      mode: "demo", fileHref: result.fileHref, allowedDownloadHosts, fetchImpl
    });
    const validated = await validateOkxDemoAccountBillsArchive({
      mode: "demo", year, quarter, status: "finished", fileHref: result.fileHref,
      allowedDownloadHosts, fileBytes: downloaded.fileBytes,
      contentType: downloaded.contentType, cryptoProvider
    });
    if (validated.state !== "VALIDATED" || validated.imported !== false ||
        validated.riskEngineEligible !== false) fail("ARCHIVE_VALIDATION_NOT_ACCEPTABLE");
    const staged = await stub.importValidatedArchive({
      year, quarter, type: type ?? null, sha256: validated.sha256,
      records: validated.records, now: clock()
    });
    if (staged?.staged !== true || staged.importedToTradingLedger !== false ||
        staged.riskEngineEligible !== false) fail("ARCHIVE_STAGING_RESULT_INVALID");
    return Object.freeze({ mode: "demo", readOnly: true, state: "STAGED",
      year, quarter, sha256: validated.sha256, rowCount: validated.rowCount,
      novelRowCount: staged.novelRowCount, duplicate: staged.duplicate === true,
      importedToTradingLedger: false, complete: false, riskEngineEligible: false });
  }
  return Object.freeze({ run, checkAndStage });
}
