import { createHash, verify as verifySignature } from "node:crypto";

const SCHEMA_VERSION = "okx-history-recovery-evidence/v1";
const STREAMS = new Map([
  ["fills:BTC-USDT-SWAP", { kind: "fills", instrument: "BTC-USDT-SWAP", currency: "USDT" }],
  ["fills:ETH-USDT-SWAP", { kind: "fills", instrument: "ETH-USDT-SWAP", currency: "USDT" }],
  ["funding:BTC-USDT-SWAP", { kind: "funding", instrument: "BTC-USDT-SWAP", currency: "USDT" }],
  ["funding:ETH-USDT-SWAP", { kind: "funding", instrument: "ETH-USDT-SWAP", currency: "USDT" }],
  ["account-bills:USDT", { kind: "account-bills", instrument: null, currency: "USDT" }]
]);
const DECIMAL_ID = /^(0|[1-9]\d{0,23})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function fail(code) { throw new Error(code); }
function isObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function isDecimalString(value) { return typeof value === "string" && DECIMAL_ID.test(value); }
function isFiniteDecimal(value) {
  return typeof value === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
}
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function isCalendarValidRfc3339(value) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, zone, , offsetHour, offsetMinute] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate() ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
  if (zone !== "Z" && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) return false;
  return true;
}

// Canonical JSON for signing: recursively sort object keys; preserve array order;
// use JSON's UTF-8 string/number representation and reject non-JSON values.
export function canonicalizeRecoveryManifest(value) {
  const ancestors = new Set();
  function encode(item) {
    if (item === null || typeof item === "string" || typeof item === "boolean") return JSON.stringify(item);
    if (typeof item === "number") {
      if (!Number.isFinite(item)) fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
      return JSON.stringify(item);
    }
    if (typeof item !== "object" || item === null) fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
    if (ancestors.has(item)) fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
    ancestors.add(item);
    try {
      if (Array.isArray(item)) {
        const parts = [];
        for (let index = 0; index < item.length; index++) {
          if (!Object.prototype.hasOwnProperty.call(item, index)) fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
          parts.push(encode(item[index]));
        }
        if (Reflect.ownKeys(item).some(key => typeof key === "symbol" ||
            (key !== "length" && !(typeof key === "string" && /^(0|[1-9]\d*)$/.test(key) && Number(key) < item.length)))) {
          fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
        }
        return "[" + parts.join(",") + "]";
      }
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
      const keys = Reflect.ownKeys(item);
      if (keys.some(key => typeof key !== "string")) fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
      const sorted = keys.sort();
      return "{" + sorted.map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
          fail("RECOVERY_MANIFEST_NON_JSON_VALUE");
        }
        return JSON.stringify(key) + ":" + encode(descriptor.value);
      }).join(",") + "}";
    } finally {
      ancestors.delete(item);
    }
  }
  return encode(value);
}

function validateRecord(record, kind, instrument) {
  if (!isObject(record) || !isDecimalString(record.billId)) fail("RECOVERY_RECORD_INVALID");
  if (kind === "fills") {
    if (record.instType !== "SWAP" || record.instId !== instrument ||
        typeof record.tradeId !== "string" || !record.tradeId ||
        typeof record.fillTime !== "string" || !/^\d{13}$/.test(record.fillTime) ||
        !isFiniteDecimal(record.fillPnl) ||
        !isFiniteDecimal(record.fee) ||
        record.feeCcy !== "USDT" || typeof record.subType !== "string" ||
        !/^\d+$/.test(record.subType) || !["long", "short", "net"].includes(record.posSide)) {
      fail("RECOVERY_FILL_RECORD_INVALID");
    }
  } else if (kind === "funding") {
    if (record.instType !== "SWAP" || record.instId !== instrument ||
        record.type !== "8" || record.ccy !== "USDT" || record.mgnMode !== "isolated" ||
        typeof record.subType !== "string" || !/^\d+$/.test(record.subType) ||
        typeof record.ts !== "string" || !/^\d{13}$/.test(record.ts) ||
        !isFiniteDecimal(record.balChg) ||
        !isFiniteDecimal(record.pnl)) {
      fail("RECOVERY_FUNDING_RECORD_INVALID");
    }
  } else if (kind === "account-bills") {
    if (record.ccy !== "USDT" || typeof record.ts !== "string" || !/^\d{13}$/.test(record.ts) ||
        typeof record.type !== "string" || !/^\d+$/.test(record.type) ||
        typeof record.subType !== "string" || !/^\d+$/.test(record.subType) ||
        !isFiniteDecimal(record.balChg)) {
      fail("RECOVERY_ACCOUNT_BILL_RECORD_INVALID");
    }
  }
}

function decodeSignature(value) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    fail("RECOVERY_SIGNATURE_ENCODING_INVALID");
  }
  const decoded = Buffer.from(value, "base64");
  if (!decoded.length || decoded.toString("base64") !== value) fail("RECOVERY_SIGNATURE_ENCODING_INVALID");
  return decoded;
}

/**
 * Validates a signed Demo recovery evidence package without writing to a ledger.
 * A successful result is validation evidence only, never authorization to rebaseline.
 */
export function validateHistoryRecoveryEvidence({
  manifest, evidenceBytes, trustedKeys = [], trustedSources = []
} = {}) {
  if (!isObject(manifest) || manifest.schema_version !== SCHEMA_VERSION) fail("RECOVERY_MANIFEST_SCHEMA_INVALID");
  if (manifest.environment !== "demo") fail("RECOVERY_ENVIRONMENT_NOT_DEMO");
  const stream = STREAMS.get(manifest.stream_key);
  if (!stream) fail("RECOVERY_STREAM_UNSUPPORTED");

  if (!isObject(manifest.source) ||
      typeof manifest.source.source_id !== "string" || !manifest.source.source_id ||
      typeof manifest.source.export_job_id !== "string" || !manifest.source.export_job_id ||
      typeof manifest.source.record_locator !== "string" || !manifest.source.record_locator) {
    fail("RECOVERY_SOURCE_METADATA_INVALID");
  }
  if (typeof manifest.account_scope !== "string" || !manifest.account_scope) fail("RECOVERY_ACCOUNT_SCOPE_INVALID");
  if (typeof manifest.exported_at !== "string" || !RFC3339.test(manifest.exported_at) ||
      !Number.isFinite(Date.parse(manifest.exported_at)) ||
      !isCalendarValidRfc3339(manifest.exported_at)) fail("RECOVERY_EXPORT_TIMESTAMP_INVALID");

  if (!isObject(manifest.coverage) ||
      !isDecimalString(manifest.coverage.from_bill_id_exclusive) ||
      !isDecimalString(manifest.coverage.to_bill_id_inclusive) ||
      BigInt(manifest.coverage.to_bill_id_inclusive) <= BigInt(manifest.coverage.from_bill_id_exclusive)) {
    fail("RECOVERY_COVERAGE_INVALID");
  }
  if (!isObject(manifest.scope) || manifest.scope.currency !== stream.currency ||
      manifest.scope.instrument !== stream.instrument) fail("RECOVERY_SCOPE_MISMATCH");
  if (!Number.isSafeInteger(manifest.row_count) || manifest.row_count < 1) fail("RECOVERY_ROW_COUNT_INVALID");
  if (manifest.ordering !== "newest-first") fail("RECOVERY_ORDERING_UNSUPPORTED");
  if (typeof manifest.bill_ids_sha256 !== "string" || !SHA256.test(manifest.bill_ids_sha256) ||
      typeof manifest.evidence_sha256 !== "string" || !SHA256.test(manifest.evidence_sha256)) {
    fail("RECOVERY_DIGEST_FORMAT_INVALID");
  }
  if (!isObject(manifest.completeness_attestation) ||
      typeof manifest.completeness_attestation.issuer !== "string" || !manifest.completeness_attestation.issuer ||
      typeof manifest.completeness_attestation.attestation_id !== "string" || !manifest.completeness_attestation.attestation_id ||
      typeof manifest.completeness_attestation.statement !== "string" ||
      manifest.completeness_attestation.statement !== "complete-interval-and-scope") {
    fail("RECOVERY_COMPLETENESS_ATTESTATION_INVALID");
  }

  if (!(evidenceBytes instanceof Uint8Array)) fail("RECOVERY_EVIDENCE_BYTES_REQUIRED");
  const bytes = Buffer.from(evidenceBytes);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    fail("RECOVERY_EVIDENCE_BOM_NOT_ALLOWED");
  }
  if (sha256(bytes) !== manifest.evidence_sha256) fail("RECOVERY_EVIDENCE_DIGEST_MISMATCH");
  let records;
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    records = JSON.parse(decoded);
  } catch {
    fail("RECOVERY_EVIDENCE_JSON_INVALID");
  }
  if (!Array.isArray(records) || records.length !== manifest.row_count || records.length === 0) {
    fail("RECOVERY_ROW_COUNT_MISMATCH");
  }

  const ids = [];
  let previous;
  const seen = new Set();
  for (const record of records) {
    validateRecord(record, stream.kind, stream.instrument);
    const id = record.billId;
    const numeric = BigInt(id);
    if (seen.has(id)) fail("RECOVERY_DUPLICATE_BILL_ID");
    if (previous !== undefined && numeric >= previous) fail("RECOVERY_ORDER_INVALID");
    if (numeric <= BigInt(manifest.coverage.from_bill_id_exclusive)) fail("RECOVERY_COVERAGE_LOWER_BOUND_INVALID");
    seen.add(id);
    ids.push(id);
    previous = numeric;
  }
  if (ids[0] !== manifest.coverage.to_bill_id_inclusive) fail("RECOVERY_COVERAGE_UPPER_BOUND_MISMATCH");
  const idsDigest = sha256(Buffer.from(JSON.stringify(ids), "utf8"));
  if (idsDigest !== manifest.bill_ids_sha256) fail("RECOVERY_BILL_IDS_DIGEST_MISMATCH");

  if (!Array.isArray(trustedSources) || !trustedSources.some(source =>
    source && source.sourceId === manifest.source.source_id &&
    source.issuer === manifest.completeness_attestation.issuer &&
    source.accountScope === manifest.account_scope &&
    Array.isArray(source.streams) && source.streams.includes(manifest.stream_key))) {
    fail("RECOVERY_SOURCE_NOT_TRUSTED");
  }

  const signature = manifest.signature;
  if (!isObject(signature) || typeof signature.key_id !== "string" ||
      !["Ed25519", "RSA-SHA256"].includes(signature.algorithm)) fail("RECOVERY_SIGNATURE_METADATA_INVALID");
  const key = Array.isArray(trustedKeys) && trustedKeys.find(item =>
    item && item.keyId === signature.key_id && item.algorithm === signature.algorithm &&
    item.sourceId === manifest.source.source_id);
  if (!key || typeof key.publicKey !== "string" || !key.publicKey) fail("RECOVERY_SIGNING_KEY_NOT_TRUSTED");

  const unsigned = { ...manifest };
  delete unsigned.signature;
  const signedBytes = Buffer.from(canonicalizeRecoveryManifest(unsigned), "utf8");
  const signatureBytes = decodeSignature(signature.value);
  let signatureValid = false;
  try {
    signatureValid = signature.algorithm === "Ed25519"
      ? verifySignature(null, signedBytes, key.publicKey, signatureBytes)
      : verifySignature("RSA-SHA256", signedBytes, key.publicKey, signatureBytes);
  } catch {
    fail("RECOVERY_SIGNATURE_VERIFICATION_ERROR");
  }
  if (!signatureValid) fail("RECOVERY_SIGNATURE_INVALID");

  return Object.freeze({
    valid: true,
    authorizedForRecovery: false,
    mode: "demo",
    streamKey: manifest.stream_key,
    rowCount: records.length,
    fromBillIdExclusive: manifest.coverage.from_bill_id_exclusive,
    toBillIdInclusive: manifest.coverage.to_bill_id_inclusive,
    evidenceSha256: manifest.evidence_sha256,
    billIdsSha256: manifest.bill_ids_sha256,
    sourceId: manifest.source.source_id,
    attestationId: manifest.completeness_attestation.attestation_id
  });
}


const LEDGER_STREAM_KEY = new Map([
  ["fills:BTC-USDT-SWAP","okx_demo_fills:BTC-USDT-SWAP"],
  ["fills:ETH-USDT-SWAP","okx_demo_fills:ETH-USDT-SWAP"],
  ["funding:BTC-USDT-SWAP","okx_demo_funding:BTC-USDT-SWAP"],
  ["funding:ETH-USDT-SWAP","okx_demo_funding:ETH-USDT-SWAP"],
  ["account-bills:USDT","okx_demo_account_bills:USDT"]
]);

/**
 * Validates signed evidence and binds it to one exact persisted Demo history gap.
 * This prepares an approval payload only; it never authorizes or performs recovery.
 */
export function prepareHistoryRecoveryApproval({
  manifest, evidenceBytes, trustedKeys = [], trustedSources = [],
  expectedAccountScope, refreshState
} = {}) {
  const validation = validateHistoryRecoveryEvidence({
    manifest, evidenceBytes, trustedKeys, trustedSources
  });
  if (typeof expectedAccountScope !== "string" || !expectedAccountScope.trim() ||
      manifest.account_scope !== expectedAccountScope) {
    fail("RECOVERY_ACCOUNT_SCOPE_MISMATCH");
  }
  const expectedStreamKey = LEDGER_STREAM_KEY.get(manifest.stream_key);
  if (!expectedStreamKey || !isObject(refreshState) || refreshState.streamKey !== expectedStreamKey) {
    fail("RECOVERY_STREAM_STATE_MISMATCH");
  }
  if (refreshState.status !== "HISTORY_GAP") fail("RECOVERY_GAP_STATE_REQUIRED");
  if (!isDecimalString(refreshState.lastSuccessfulHighWaterBillId) ||
      manifest.coverage.from_bill_id_exclusive !== refreshState.lastSuccessfulHighWaterBillId) {
    fail("RECOVERY_LOWER_BOUND_MISMATCH");
  }
  if (!isDecimalString(refreshState.targetHighWaterBillId) ||
      refreshState.targetHighWaterBillId !== refreshState.lastSuccessfulHighWaterBillId) {
    fail("RECOVERY_TARGET_HIGH_WATER_MISMATCH");
  }
  if (![refreshState.cycleStartedAt, refreshState.updatedAt,
        refreshState.pagesCommitted, refreshState.rowsCommitted].every(value =>
        Number.isSafeInteger(value) && value >= 0)) {
    fail("RECOVERY_GAP_STATE_REVISION_INVALID");
  }
  if (!isDecimalString(refreshState.cycleMaxBillId) ||
      manifest.coverage.to_bill_id_inclusive !== refreshState.cycleMaxBillId) {
    fail("RECOVERY_GAP_CYCLE_MAX_MISMATCH");
  }
  if (!isDecimalString(refreshState.inProgressAfterBillId) ||
      BigInt(refreshState.inProgressAfterBillId) <= BigInt(refreshState.lastSuccessfulHighWaterBillId) ||
      BigInt(refreshState.inProgressAfterBillId) > BigInt(refreshState.cycleMaxBillId)) {
    fail("RECOVERY_GAP_CURSOR_MISMATCH");
  }

  const approvalPayload = Object.freeze({
    purpose: "okx-demo-history-gap-recovery",
    environment: "demo",
    accountScope: manifest.account_scope,
    streamKey: expectedStreamKey,
    lastSuccessfulHighWaterBillId: refreshState.lastSuccessfulHighWaterBillId,
    targetHighWaterBillId: refreshState.targetHighWaterBillId,
    inProgressAfterBillId: refreshState.inProgressAfterBillId,
    cycleMaxBillId: refreshState.cycleMaxBillId,
    cycleStartedAt: refreshState.cycleStartedAt,
    stateUpdatedAt: refreshState.updatedAt,
    pagesCommitted: refreshState.pagesCommitted,
    rowsCommitted: refreshState.rowsCommitted,
    fromBillIdExclusive: manifest.coverage.from_bill_id_exclusive,
    toBillIdInclusive: manifest.coverage.to_bill_id_inclusive,
    evidenceSha256: validation.evidenceSha256,
    billIdsSha256: validation.billIdsSha256,
    rowCount: validation.rowCount,
    sourceId: validation.sourceId,
    attestationId: validation.attestationId
  });
  return Object.freeze({
    validation,
    approvalRequired: true,
    authorizedForRecovery: false,
    approvalPayload
  });
}
