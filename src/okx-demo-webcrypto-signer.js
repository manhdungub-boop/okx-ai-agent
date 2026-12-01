const DEMO_HEADER = "1";
const ALLOWED_GET_PATHS = new Set([
  "/api/v5/account/balance",
  "/api/v5/account/account-position-risk?instType=SWAP"
]);

function fail(code) { throw new Error(code); }
function allowedGetPath(value) {
  if (ALLOWED_GET_PATHS.has(value)) return true;
  if (typeof value !== "string") return false;
  return /^\\/api\\/v5\\/trade\\/order\\?instId=(?:BTC-USDT-SWAP|ETH-USDT-SWAP)&clOrdId=[A-Za-z0-9]{1,32}$/.test(value) ||
    /^\\/api\\/v5\\/trade\\/order-algo\\?algoClOrdId=[A-Za-z0-9]{1,32}$/.test(value);
}
function validSecret(value) { return typeof value === "string" && value.trim().length > 0; }

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Workers-Web-Crypto implementation of OKX Demo GET request signing.
 * This deliberately signs only the two account snapshot endpoints needed by
 * the Preview snapshot runtime. It has no order/write signing surface.
 */
export function createOkxDemoWebCryptoSigner({
  mode, readOnly, apiKey, secretKey, passphrase,
  cryptoProvider = globalThis.crypto,
  clock = () => Date.now()
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (readOnly !== true) fail("READ_ONLY_MODE_REQUIRED");
  if (!validSecret(apiKey) || !validSecret(secretKey) || !validSecret(passphrase)) {
    fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof clock !== "function" ||
      typeof btoa !== "function") {
    fail("WEB_CRYPTO_UNAVAILABLE");
  }

  async function signGet(requestPath) {
    if (typeof requestPath !== "string" || !allowedGetPath(requestPath)) {
      fail("OKX_DEMO_GET_PATH_NOT_ALLOWED");
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    const timestamp = new Date(now).toISOString();
    const prehash = timestamp + "GET" + requestPath;
    const key = await cryptoProvider.subtle.importKey(
      "raw",
      new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = await cryptoProvider.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(prehash)
    );
    return Object.freeze({
      "OK-ACCESS-KEY": apiKey,
      "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
      "OK-ACCESS-TIMESTAMP": timestamp,
      "OK-ACCESS-PASSPHRASE": passphrase,
      "x-simulated-trading": DEMO_HEADER,
      accept: "application/json"
    });
  }

  return Object.freeze({ signGet, mode: "demo", readOnly: true });
}
