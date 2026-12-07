import { createHmac } from "node:crypto";

const API_ORIGIN = "https://openapi.okx.com";
const TIME_PATH = "/api/v5/public/time";
const CONFIG_PATH = "/api/v5/account/config";
const MAX_RESPONSE_CHARS = 65536;

function fail(code) { throw new Error(code); }

async function readJson(response, failureCode) {
  if (!response || response.status !== 200) fail(failureCode);
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail(failureCode);
  let raw;
  try { raw = await response.text(); } catch { fail(failureCode); }
  if (typeof raw !== "string" || !raw.length || raw.length > MAX_RESPONSE_CHARS) fail(failureCode);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail(failureCode);
    return parsed;
  } catch { fail(failureCode); }
}

/**
 * Credential smoke test for OKX Demo Trading. It performs exactly two GETs:
 * public server time, then private account configuration with x-simulated-trading: 1.
 * It never calls order, amend, cancel, transfer, or withdrawal endpoints.
 */
export async function runOkxDemoReadOnlySmoke({
  apiKey, secretKey, passphrase,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000
} = {}) {
  if ([apiKey, secretKey, passphrase].some(value =>
    typeof value !== "string" || !value.trim() || value.length > 1024)) {
    fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  if (typeof fetchImpl !== "function" || !Number.isInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 30000) fail("OKX_DEMO_SMOKE_CONFIGURATION_INVALID");

  const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
  let timeResponse;
  try {
    timeResponse = await fetchImpl(API_ORIGIN + TIME_PATH, {
      method: "GET", redirect: "error", cache: "no-store",
      headers: { accept: "application/json" }, ...(signal ? { signal } : {})
    });
  } catch { fail("OKX_DEMO_TIME_ENDPOINT_UNAVAILABLE"); }
  const timePayload = await readJson(timeResponse, "OKX_DEMO_TIME_ENDPOINT_UNAVAILABLE");
  const serverMs = Number(timePayload?.data?.[0]?.ts);
  if (timePayload.code !== "0" || !Number.isSafeInteger(serverMs) || serverMs <= 0) {
    fail("OKX_DEMO_SERVER_TIME_INVALID");
  }

  let timestamp;
  try { timestamp = new Date(serverMs).toISOString(); }
  catch { fail("OKX_DEMO_SERVER_TIME_INVALID"); }
  const signature = createHmac("sha256", secretKey)
    .update(timestamp + "GET" + CONFIG_PATH)
    .digest("base64");

  let accountResponse;
  try {
    accountResponse = await fetchImpl(API_ORIGIN + CONFIG_PATH, {
      method: "GET", redirect: "error", cache: "no-store",
      headers: {
        accept: "application/json",
        "OK-ACCESS-KEY": apiKey,
        "OK-ACCESS-SIGN": signature,
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": passphrase,
        "x-simulated-trading": "1"
      },
      ...(signal ? { signal } : {})
    });
  } catch { fail("OKX_DEMO_ACCOUNT_CONFIG_UNAVAILABLE"); }

  const accountPayload = await readJson(accountResponse, "OKX_DEMO_ACCOUNT_CONFIG_UNAVAILABLE");
  if (accountPayload.code !== "0" || !Array.isArray(accountPayload.data) ||
      accountPayload.data.length !== 1 || !accountPayload.data[0] ||
      typeof accountPayload.data[0] !== "object") {
    const code = typeof accountPayload.code === "string" && /^[0-9]{1,8}$/.test(accountPayload.code)
      ? accountPayload.code : "UNKNOWN";
    fail("OKX_DEMO_ACCOUNT_CONFIG_REJECTED_" + code);
  }
  return Object.freeze({ ok: true, mode: "demo", readOnly: true, endpoint: "account-config" });
}

if (process.env.OKX_DEMO_READONLY_SMOKE === "1") {
  try {
    await runOkxDemoReadOnlySmoke({
      apiKey: process.env.OKX_DEMO_API_KEY,
      secretKey: process.env.OKX_DEMO_SECRET_KEY,
      passphrase: process.env.OKX_DEMO_PASSPHRASE
    });
    process.stdout.write("OKX_DEMO_READONLY_SMOKE_SUCCESS\n");
  } catch (error) {
    const code = typeof error?.message === "string" && /^OKX_DEMO_[A-Z0-9_]{1,96}$/.test(error.message)
      ? error.message : "OKX_DEMO_READONLY_SMOKE_FAILED";
    process.stderr.write(code + "\n");
    process.exitCode = 1;
  }
}
