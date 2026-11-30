import { createPublicKey, verify as verifySignature } from "node:crypto";

const decodeSegment = segment => {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const decoded = Buffer.from(segment, "base64url");
    if (decoded.length === 0 || decoded.toString("base64url") !== segment) return null;
    return decoded;
  } catch { return null; }
};

const parseObject = bytes => {
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
};

const getClaim = (claims, path) => {
  if (typeof path !== "string" || !path || path.split(".").some(part => !part)) return undefined;
  return path.split(".").reduce((value, key) => value && typeof value === "object" ? value[key] : undefined, claims);
};

function validJwk(jwk, kid) {
  return jwk && typeof jwk === "object" && jwk.kid === kid &&
    jwk.kty === "RSA" && (!jwk.use || jwk.use === "sig") &&
    (!jwk.alg || jwk.alg === "RS256") &&
    (!jwk.key_ops || (Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify"))) &&
    typeof jwk.n === "string" && typeof jwk.e === "string";
}

/**
 * Creates a fail-closed OIDC/JWT Bearer authenticator.
 * getJwks must fetch/cache keys from a preconfigured, trusted HTTPS issuer;
 * token headers are never allowed to select a key URL.
 */
export function createOidcBearerAuthenticator({
  issuer,
  audience,
  getJwks,
  roleClaim = "roles",
  reviewerRole = "reviewer",
  allowedSubjects,
  clock = () => Date.now(),
  clockToleranceSeconds = 60
} = {}) {
  const subjectAllowlist = allowedSubjects === undefined ? null :
    Array.isArray(allowedSubjects) && allowedSubjects.length > 0 &&
    allowedSubjects.length <= 100 && allowedSubjects.every(subject =>
      typeof subject === "string" && subject.trim().length > 0 && subject.length <= 256) &&
    new Set(allowedSubjects).size === allowedSubjects.length ? new Set(allowedSubjects) : undefined;
  if (typeof issuer !== "string" || !issuer || typeof audience !== "string" || !audience ||
      typeof getJwks !== "function" || typeof clock !== "function" ||
      (allowedSubjects !== undefined && subjectAllowlist === undefined) ||
      typeof roleClaim !== "string" || !roleClaim || typeof reviewerRole !== "string" || !reviewerRole ||
      !Number.isInteger(clockToleranceSeconds) || clockToleranceSeconds < 0 || clockToleranceSeconds > 300) {
    throw new Error("INVALID_OIDC_CONFIGURATION");
  }

  return async function authenticateRequest(req) {
    const authorization = req?.headers?.authorization;
    if (typeof authorization !== "string" || authorization.length > 16384) return null;
    const match = authorization.match(/^Bearer ([A-Za-z0-9_.-]+)$/);
    if (!match) return null;

    const parts = match[1].split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedClaims, encodedSignature] = parts;
    const headerBytes = decodeSegment(encodedHeader);
    const claimsBytes = decodeSegment(encodedClaims);
    const signature = decodeSegment(encodedSignature);
    if (!headerBytes || !claimsBytes || !signature) return null;

    const header = parseObject(headerBytes);
    const claims = parseObject(claimsBytes);
    if (!header || !claims || header.alg !== "RS256" ||
        typeof header.kid !== "string" || !header.kid ||
        (header.typ !== undefined && header.typ !== "JWT") ||
        header.crit !== undefined || header.b64 !== undefined ||
        Object.keys(header).some(key => !["alg", "kid", "typ"].includes(key))) return null;

    // Provider must be bound to configured issuer/JWKS URI and must implement
    // bounded caching/rotation. No token-controlled jku, x5u, or discovery URL.
    const jwks = await getJwks({ kid: header.kid });
    if (!jwks || !Array.isArray(jwks.keys)) throw new Error("OIDC_JWKS_UNAVAILABLE");
    const matches = jwks.keys.filter(key => key?.kid === header.kid);
    if (matches.length !== 1 || !validJwk(matches[0], header.kid)) return null;

    let publicKey;
    try { publicKey = createPublicKey({ key: matches[0], format: "jwk" }); }
    catch { return null; }
    const signed = Buffer.from(encodedHeader + "." + encodedClaims, "ascii");
    let signatureValid = false;
    try { signatureValid = verifySignature("RSA-SHA256", signed, publicKey, signature); }
    catch { return null; }
    if (!signatureValid) return null;

    const nowMs = clock();
    if (!Number.isFinite(nowMs)) throw new Error("INVALID_CLOCK");
    const now = Math.floor(nowMs / 1000);
    const tolerance = clockToleranceSeconds;
    const aud = claims.aud;
    const audienceMatches = typeof aud === "string" ? aud === audience :
      Array.isArray(aud) && aud.every(item => typeof item === "string") && aud.includes(audience);
    if (claims.iss !== issuer || !audienceMatches ||
        typeof claims.sub !== "string" || !claims.sub.trim() ||
        !Number.isFinite(claims.exp) || claims.exp <= now - tolerance ||
        !Number.isFinite(claims.iat) || claims.iat > now + tolerance ||
        claims.exp <= claims.iat ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + tolerance))) return null;

    if (subjectAllowlist !== null) {
      if (!subjectAllowlist.has(claims.sub)) return null;
      // The reviewer role is derived from the server-side subject allowlist,
      // never from a user-editable or token-supplied role claim.
      return Object.freeze({ subject: claims.sub, roles: Object.freeze([reviewerRole]) });
    }

    const roles = getClaim(claims, roleClaim);
    if (!Array.isArray(roles) || !roles.every(role => typeof role === "string") ||
        !roles.includes(reviewerRole)) return null;

    return Object.freeze({ subject: claims.sub, roles: Object.freeze([...roles]) });
  };
}
