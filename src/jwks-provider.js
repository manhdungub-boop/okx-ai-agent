const DEFAULTS = Object.freeze({
  ttlMs: 5 * 60_000,
  maxTtlMs: 15 * 60_000,
  timeoutMs: 5_000,
  maxResponseBytes: 256 * 1024,
  maxKeys: 32,
  unknownKidCooldownMs: 10_000
});

function validBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const decoded = Buffer.from(value, "base64url");
    return decoded.length > 0 && decoded.toString("base64url") === value;
  } catch { return false; }
}

function validateKey(key) {
  return key && typeof key === "object" && !Array.isArray(key) &&
    key.kty === "RSA" && typeof key.kid === "string" &&
    /^[A-Za-z0-9._-]{1,128}$/.test(key.kid) &&
    (key.use === undefined || key.use === "sig") &&
    (key.alg === undefined || key.alg === "RS256") &&
    (key.key_ops === undefined || (Array.isArray(key.key_ops) && key.key_ops.length === 1 && key.key_ops[0] === "verify")) &&
    validBase64Url(key.n) && validBase64Url(key.e);
}

function parseMaxAge(value, fallback, ceiling) {
  if (typeof value !== "string") return fallback;
  if (/(?:^|,)\s*(?:no-store|no-cache)\b/i.test(value)) return 0;
  const match = value.match(/(?:^|,)\s*max-age\s*=\s*(\d+)\s*(?:,|$)/i);
  if (!match) return fallback;
  const seconds = Number(match[1]);
  if (!Number.isSafeInteger(seconds)) return fallback;
  return Math.min(ceiling, Math.max(0, seconds * 1000));
}

async function readBoundedBody(response, maxBytes) {
  const declared = response.headers?.get?.("content-length");
  if (declared !== null && declared !== undefined) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) {
      throw new Error("JWKS_RESPONSE_TOO_LARGE");
    }
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error("JWKS_RESPONSE_TOO_LARGE");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, total);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw new Error("JWKS_RESPONSE_TOO_LARGE");
  return bytes;
}

/**
 * Fetches JWKS only from a pinned HTTPS URL. No discovery or token-header URL
 * is followed. All failures reject so the caller can fail closed.
 */
export function createPinnedJwksProvider({
  issuer,
  jwksUri,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  ttlMs = DEFAULTS.ttlMs,
  maxTtlMs = DEFAULTS.maxTtlMs,
  timeoutMs = DEFAULTS.timeoutMs,
  maxResponseBytes = DEFAULTS.maxResponseBytes,
  maxKeys = DEFAULTS.maxKeys,
  unknownKidCooldownMs = DEFAULTS.unknownKidCooldownMs
} = {}) {
  let url;
  let issuerUrl;
  try {
    url = new URL(jwksUri);
    issuerUrl = new URL(issuer);
  } catch { throw new Error("INVALID_JWKS_CONFIGURATION"); }
  if (typeof issuer !== "string" || !issuer || typeof jwksUri !== "string" ||
      issuerUrl.protocol !== "https:" || issuerUrl.username || issuerUrl.password || issuerUrl.search || issuerUrl.hash ||
      url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(ttlMs) || ttlMs < 1 ||
      !Number.isSafeInteger(maxTtlMs) || maxTtlMs < ttlMs ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 128 || maxResponseBytes > 2_000_000 ||
      !Number.isSafeInteger(maxKeys) || maxKeys < 1 || maxKeys > 128 ||
      !Number.isSafeInteger(unknownKidCooldownMs) || unknownKidCooldownMs < 0 || unknownKidCooldownMs > 300_000) {
    throw new Error("INVALID_JWKS_CONFIGURATION");
  }

  let cached = null;
  let expiresAt = 0;
  let lastUnknownKidRefreshAt = Number.NEGATIVE_INFINITY;
  let inflight = null;

  async function fetchKeys() {
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("JWKS_FETCH_TIMEOUT"));
        }, timeoutMs);
      });
      const response = await Promise.race([
        fetchImpl(jwksUri, {
          method: "GET",
          headers: { accept: "application/json" },
          redirect: "error",
          signal: controller.signal
        }),
        timeout
      ]);
      if (!response || response.status !== 200 || response.ok !== true) {
        throw new Error("JWKS_HTTP_ERROR");
      }
      const contentType = response.headers?.get?.("content-type") ?? "";
      if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) {
        throw new Error("JWKS_CONTENT_TYPE_INVALID");
      }
      const bytes = await readBoundedBody(response, maxResponseBytes);
      let document;
      try { document = JSON.parse(bytes.toString("utf8")); }
      catch { throw new Error("JWKS_JSON_INVALID"); }
      if (!document || typeof document !== "object" || Array.isArray(document) ||
          !Array.isArray(document.keys) || document.keys.length < 1 || document.keys.length > maxKeys) {
        throw new Error("JWKS_DOCUMENT_INVALID");
      }
      const signingKeys = document.keys.filter(key => key?.use === undefined || key.use === "sig");
      if (signingKeys.length < 1 || signingKeys.length > maxKeys ||
          !signingKeys.every(validateKey) ||
          new Set(signingKeys.map(key => key.kid)).size !== signingKeys.length) {
        throw new Error("JWKS_KEYS_INVALID");
      }
      const now = clock();
      if (!Number.isFinite(now)) throw new Error("INVALID_CLOCK");
      const cacheTtl = parseMaxAge(response.headers?.get?.("cache-control"), ttlMs, maxTtlMs);
      cached = Object.freeze({ keys: Object.freeze(signingKeys.map(key => Object.freeze({ ...key }))) });
      expiresAt = now + Math.min(maxTtlMs, cacheTtl);
      return cached;
    } finally {
      clearTimeout(timer);
    }
  }

  async function load(force = false) {
    const now = clock();
    if (!Number.isFinite(now)) throw new Error("INVALID_CLOCK");
    if (!force && cached && now < expiresAt) return cached;
    if (!inflight) {
      inflight = fetchKeys().finally(() => { inflight = null; });
    }
    return inflight;
  }

  return Object.freeze({
    issuer,
    jwksUri,
    async getJwks({ kid } = {}) {
      const hadCachedKeys = cached !== null;
      const keys = await load(false);
      if (!hadCachedKeys || kid === undefined || keys.keys.some(key => key.kid === kid)) return keys;
      const now = clock();
      if (!Number.isFinite(now)) throw new Error("INVALID_CLOCK");
      if (now - lastUnknownKidRefreshAt < unknownKidCooldownMs) return keys;
      lastUnknownKidRefreshAt = now;
      return load(true);
    }
  });
}
