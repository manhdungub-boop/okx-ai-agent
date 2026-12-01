const MAX_TOKEN_CHARS = 16384;
const MAX_JWKS_BYTES = 65536;

function fail(code) { throw new Error(code); }
function decodeBase64Url(segment) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const base64 = segment.replaceAll("-", "+").replaceAll("_", "/") +
      "=".repeat((4 - segment.length % 4) % 4);
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    if (!bytes.length) return null;
    return bytes;
  } catch { return null; }
}
function parseObject(bytes) {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
function validJwk(jwk, kid) {
  return jwk && typeof jwk === "object" && jwk.kid === kid &&
    jwk.kty === "RSA" && (!jwk.use || jwk.use === "sig") &&
    (!jwk.alg || jwk.alg === "RS256") &&
    !jwk.d && !jwk.p && !jwk.q && !jwk.dp && !jwk.dq && !jwk.qi && !jwk.oth &&
    (!jwk.key_ops || Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify")) &&
    typeof jwk.n === "string" && typeof jwk.e === "string";
}

/**
 * Cloudflare Access JWT verifier for a single owner/reviewer identity.
 * The issuer and JWKS URL are pinned by configuration; JWT headers cannot
 * select a key URL. Uses WebCrypto only and is compatible with Workers.
 */
export function createCloudflareAccessAuthenticator({
  teamDomain, audience, allowedEmails,
  fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto,
  clock = () => Date.now(),
  jwksCacheTtlMs = 300000,
  clockToleranceSeconds = 60
} = {}) {
  if (typeof teamDomain !== "string" ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/i.test(teamDomain) ||
      typeof audience !== "string" || !audience.trim() ||
      !Array.isArray(allowedEmails) || !allowedEmails.length ||
      !allowedEmails.every(email => typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
      typeof fetchImpl !== "function" ||
      !cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.verify !== "function" ||
      typeof clock !== "function" ||
      !Number.isSafeInteger(jwksCacheTtlMs) || jwksCacheTtlMs < 1000 || jwksCacheTtlMs > 3600000 ||
      !Number.isInteger(clockToleranceSeconds) || clockToleranceSeconds < 0 || clockToleranceSeconds > 300) {
    fail("INVALID_CLOUDFLARE_ACCESS_CONFIGURATION");
  }
  const issuer = "https://" + teamDomain;
  const jwksUrl = issuer + "/cdn-cgi/access/certs";
  const emailAllowlist = new Set(allowedEmails.map(email => email.trim().toLowerCase()));
  let cachedJwks = null;
  let cachedUntil = 0;

  async function getJwks(now) {
    if (cachedJwks && now < cachedUntil) return cachedJwks;
    const response = await fetchImpl(jwksUrl, {
      method: "GET", redirect: "error", headers: { accept: "application/json" }
    });
    if (!response || response.status !== 200 || response.ok !== true) fail("ACCESS_JWKS_UNAVAILABLE");
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail("ACCESS_JWKS_CONTENT_TYPE_INVALID");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.byteLength > MAX_JWKS_BYTES) fail("ACCESS_JWKS_SIZE_INVALID");
    const parsed = parseObject(bytes);
    if (!parsed || !Array.isArray(parsed.keys) || !parsed.keys.length) fail("ACCESS_JWKS_INVALID");
    cachedJwks = parsed;
    cachedUntil = now + jwksCacheTtlMs;
    return cachedJwks;
  }

  return async function authenticateCloudflareAccessRequest(request) {
    const token = request?.headers?.get?.("Cf-Access-Jwt-Assertion");
    if (typeof token !== "string" || token.length > MAX_TOKEN_CHARS) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedClaims, encodedSignature] = parts;
    const headerBytes = decodeBase64Url(encodedHeader);
    const claimsBytes = decodeBase64Url(encodedClaims);
    const signature = decodeBase64Url(encodedSignature);
    if (!headerBytes || !claimsBytes || !signature) return null;
    const header = parseObject(headerBytes);
    const claims = parseObject(claimsBytes);
    if (!header || !claims || header.alg !== "RS256" ||
        typeof header.kid !== "string" || !header.kid ||
        (header.typ !== undefined && header.typ !== "JWT") ||
        Object.keys(header).some(key => !["alg", "kid", "typ"].includes(key))) return null;

    const nowMs = clock();
    if (!Number.isFinite(nowMs) || nowMs <= 0) fail("INVALID_ACCESS_CLOCK");
    const nowSeconds = Math.floor(nowMs / 1000);
    const jwks = await getJwks(nowMs);
    const matching = jwks.keys.filter(key => key?.kid === header.kid);
    if (matching.length !== 1 || !validJwk(matching[0], header.kid)) return null;

    let publicKey;
    try {
      publicKey = await cryptoProvider.subtle.importKey(
        "jwk", matching[0],
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false, ["verify"]
      );
    } catch { return null; }
    let valid = false;
    try {
      valid = await cryptoProvider.subtle.verify(
        "RSASSA-PKCS1-v1_5", publicKey, signature,
        new TextEncoder().encode(encodedHeader + "." + encodedClaims)
      );
    } catch { return null; }
    if (!valid) return null;

    const aud = claims.aud;
    const audienceMatches = typeof aud === "string" ? aud === audience :
      Array.isArray(aud) && aud.every(value => typeof value === "string") && aud.includes(audience);
    const tolerance = clockToleranceSeconds;
    if (claims.iss !== issuer || !audienceMatches ||
        typeof claims.sub !== "string" || !claims.sub.trim() ||
        typeof claims.email !== "string" || !emailAllowlist.has(claims.email.trim().toLowerCase()) ||
        !Number.isFinite(claims.exp) || claims.exp <= nowSeconds - tolerance ||
        !Number.isFinite(claims.iat) || claims.iat > nowSeconds + tolerance ||
        claims.exp <= claims.iat ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + tolerance))) return null;

    return Object.freeze({
      subject: claims.sub,
      email: claims.email.trim().toLowerCase(),
      reviewer: claims.email.trim().toLowerCase(),
      roles: Object.freeze(["reviewer"]),
      issuer,
      audience
    });
  };
}
