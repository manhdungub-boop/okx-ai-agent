import { createOkxDemoWebCryptoSigner } from "./okx-demo-webcrypto-signer.js";
import { createOkxDemoWorkerAccountClient } from "./okx-demo-worker-account-client.js";
import { syncOkxDemoReadOnlySnapshots } from "./okx-demo-snapshot-sync.js";
import { createOkxDemoExecutionRuntime } from "./okx-demo-execution-runtime.js";
export { OkxDemoSnapshotLedger } from "./okx-demo-durable-object-ledger.js";

const MIN_INTERVAL_MS = 60_000;
const LEASE_MS = 30_000;
const OBJECT_NAME = "okx-demo-preview-single-account";

function fail(code) { throw new Error(code); }

/**
 * Bounded Cron entry point for an isolated Preview Worker.
 * Execution HTTP stays 404 unless an isolated Preview operator explicitly enables it.
 * Scheduled snapshot capture remains read-only and cannot submit orders.
 */
export async function runOkxDemoSnapshotCron(env, clock = () => Date.now()) {
  if (!env || env.OKX_DEMO_MODE !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!env.OKX_DEMO_LEDGER || typeof env.OKX_DEMO_LEDGER.idFromName !== "function" ||
      typeof env.OKX_DEMO_LEDGER.get !== "function") fail("DEMO_LEDGER_BINDING_REQUIRED");
  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_SCHEDULER_CLOCK");

  const id = env.OKX_DEMO_LEDGER.idFromName(OBJECT_NAME);
  const ledger = env.OKX_DEMO_LEDGER.get(id);
  const latest = await ledger.getLatestSnapshotTimes();
  const times = [latest?.equitySnapshotAt ?? null, latest?.cashBalanceSnapshotAt ?? null]
    .filter(value => value !== null);
  if (times.some(value => !Number.isSafeInteger(value) || value <= 0 || value > now)) {
    return Object.freeze({
      status: "ATTENTION_REQUIRED", reason: "SNAPSHOT_CLOCK_SKEW",
      mode: "demo", readOnly: true, orderExecution: false
    });
  }
  const due = times.length !== 2 || times.some(value => now - value >= MIN_INTERVAL_MS);
  if (!due) {
    return Object.freeze({
      status: "NOT_DUE", mode: "demo", readOnly: true, orderExecution: false,
      nextDueAt: Math.min(...times) + MIN_INTERVAL_MS
    });
  }

  const token = globalThis.crypto?.randomUUID?.();
  if (!token) fail("SECURE_RANDOM_UNAVAILABLE");
  const lease = await ledger.claimSnapshotRun({ token, now, leaseMs: LEASE_MS });
  if (!lease?.claimed) {
    return Object.freeze({
      status: "SKIPPED_ALREADY_RUNNING", mode: "demo",
      readOnly: true, orderExecution: false
    });
  }

  try {
    const signer = createOkxDemoWebCryptoSigner({
      mode: "demo", readOnly: true,
      apiKey: env.OKX_DEMO_API_KEY,
      secretKey: env.OKX_DEMO_SECRET_KEY,
      passphrase: env.OKX_DEMO_PASSPHRASE,
      cryptoProvider: globalThis.crypto,
      clock
    });
    const accountClient = createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer,
      fetchImpl: globalThis.fetch, timeoutMs: 5000
    });
    const sync = await syncOkxDemoReadOnlySnapshots({
      mode: "demo", accountClient, ledger, clock
    });
    return Object.freeze({
      status: sync.equity.status === "ATTENTION_REQUIRED" ||
        sync.cashBalance.status === "ATTENTION_REQUIRED" ? "PARTIAL_OR_FAILED" : "CAPTURE_ATTEMPTED",
      mode: "demo", readOnly: true, orderExecution: false,
      equity: sync.equity.status, cashBalance: sync.cashBalance.status
    });
  } finally {
    await ledger.releaseSnapshotRun({ token });
  }
}

const PREVIEW_LANDING_PAGE = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>OKX AI Agent â Preview</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #101827; color: #e5edf7; }
    main { width: min(92vw, 36rem); box-sizing: border-box; padding: 2rem; border: 1px solid #34445b; border-radius: 1rem; background: #172438; }
    h1 { margin-top: 0; font-size: 1.7rem; }
    p { line-height: 1.6; color: #bdcadd; }
    a { display: inline-block; margin-top: .75rem; padding: .8rem 1rem; border-radius: .6rem; background: #7dd3fc; color: #082f49; font-weight: 700; text-decoration: none; }
    small { display: block; margin-top: 1.25rem; color: #93a4bb; }
  </style>
</head>
<body>
  <main>
    <h1>OKX AI Agent â Preview</h1>
    <p>ÄÃ¢y lÃ  mÃ´i trÆ°á»ng kiá»m thá»­ riÃªng. ÄÄng nháº­p Google Äá» tiáº¿p tá»¥c kiá»m tra xÃ¡c thá»±c.</p>
    <p id="auth-status" role="status" aria-live="polite">Đang kiểm tra trạng thái đăng nhập…</p>
    <a id="google-login" href="/auth/google/start">ÄÄng nháº­p báº±ng Google</a>
    <small>Cháº¿ Äá» Demo Â· Chá» Äá»c Â· KhÃ´ng gá»­i lá»nh giao dá»ch Â· KhÃ´ng pháº£i Production</small>
  </main>
  <script>
    (async () => {
      const status = document.getElementById("auth-status");
      const login = document.getElementById("google-login");
      try {
        const response = await fetch("/auth/session", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error("SESSION_STATUS_UNAVAILABLE");
        const result = await response.json();
        if (result.authenticated === true) { status.textContent = "Đã đăng nhập Google"; login.hidden = true; }
        else { status.textContent = "Chưa đăng nhập Google"; }
      } catch { status.textContent = "Chưa xác minh được trạng thái đăng nhập. Vui lòng tải lại trang."; }
    })();
  </script>
</body>
</html>`;

/** Isolated Preview Worker: root is a static landing page; trading APIs remain fail-closed. */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(PREVIEW_LANDING_PAGE, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store, max-age=0",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff"
        }
      });
    }
    const oauthRoute =
      (url.pathname === "/auth/session" && request.method === "GET") ||
      (url.pathname === "/auth/google/start" && request.method === "GET") ||
      (url.pathname === "/auth/google/sub-diagnostic/start" && request.method === "GET") ||
      (url.pathname === "/auth/google/sub-diagnostic/connectivity" && request.method === "GET") ||
      (url.pathname === "/auth/google/sub-diagnostic/jwks" && request.method === "GET") ||
      (url.pathname === "/auth/google/callback" && request.method === "GET") ||
      (url.pathname === "/auth/logout" && request.method === "POST");
    if (env?.OKX_DEMO_EXECUTION_ENABLED !== "true" && !oauthRoute) {
      return new Response("Not Found", { status: 404, headers: { "cache-control": "no-store" } });
    }
    try {
      let accessIdentity = null;
      if (ctx?.access && typeof ctx.access.getIdentity === "function") {
        try { accessIdentity = await ctx.access.getIdentity(); } catch { accessIdentity = null; }
      }
      const handle = await createOkxDemoExecutionRuntime({ env, accessIdentity });
      return await handle(request);
    } catch {
      // Never expose configuration details, OAuth tokens, signed requests, or exchange payloads.
      return new Response(JSON.stringify({ error: "DEMO_EXECUTION_UNAVAILABLE" }), {
        status: 503,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, max-age=0",
          "x-content-type-options": "nosniff"
        }
      });
    }
  },
  async scheduled(_event, env, ctx) {
    const task = runOkxDemoSnapshotCron(env).then(result => {
      if (result.status === "ATTENTION_REQUIRED" || result.status === "PARTIAL_OR_FAILED") {
        console.error("OKX_DEMO_CRON_ATTENTION_REQUIRED");
      }
      return result;
    }).catch(() => {
      // Log only a fixed marker; never expose credentials, signed requests, or exchange payloads.
      console.error("OKX_DEMO_CRON_FAILED");
    });
    ctx.waitUntil(task);
  }
};
