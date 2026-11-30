import { createOkxDemoAccountBillsArchiveWorkerClient } from "./okx-demo-account-bills-archive-worker-client.js";
import { runOkxDemoAccountBillsArchiveWorkflow } from "./okx-demo-account-bills-archive-workflow.js";

const ARCHIVE_OBJECT_NAME = "okx-demo-quarterly-account-bills-archive";
function fail(code) { throw new Error(code); }

/**
 * Builds an explicit Demo-only archive runtime from Preview environment bindings.
 * It does not expose an HTTP route or run automatically on a schedule.
 */
export function createOkxDemoAccountBillsArchiveRuntime(env, {
  fetchImpl = globalThis.fetch, cryptoProvider = globalThis.crypto,
  clock = () => Date.now()
} = {}) {
  if (!env || env.OKX_DEMO_MODE !== "demo") fail("DEMO_MODE_REQUIRED");
  const namespace = env.OKX_DEMO_ACCOUNT_BILLS_ARCHIVE;
  if (!namespace || typeof namespace.idFromName !== "function" || typeof namespace.get !== "function") {
    fail("ARCHIVE_DURABLE_OBJECT_BINDING_REQUIRED");
  }
  const id = namespace.idFromName(ARCHIVE_OBJECT_NAME);
  const stub = namespace.get(id);
  for (const method of ["get", "save", "claimDailyRequest"]) {
    if (typeof stub?.[method] !== "function") fail("ARCHIVE_DURABLE_OBJECT_RPC_INCOMPLETE");
  }
  const stateStore = Object.freeze({
    get: input => stub.get(input),
    save: input => stub.save(input),
    claimDailyRequest: input => stub.claimDailyRequest(input)
  });
  const accountClient = createOkxDemoAccountBillsArchiveWorkerClient({
    mode: "demo",
    apiKey: env.OKX_DEMO_API_KEY,
    secretKey: env.OKX_DEMO_SECRET_KEY,
    passphrase: env.OKX_DEMO_PASSPHRASE,
    fetchImpl, cryptoProvider, clock
  });
  return Object.freeze({
    run: input => runOkxDemoAccountBillsArchiveWorkflow({
      ...input, mode: "demo", accountClient, stateStore, clock
    })
  });
}
