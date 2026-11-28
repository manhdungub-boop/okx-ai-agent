import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

function canonicalize(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object") throw new Error("INVALID_PAYLOAD");
  if (seen.has(value)) throw new Error("INVALID_PAYLOAD");
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => canonicalize(item, seen));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error("INVALID_PAYLOAD");
    const result = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") throw new Error("INVALID_PAYLOAD");
      result[key] = canonicalize(item, seen);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

const fingerprint = value => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_PAYLOAD");
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
};
const sameFingerprint = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || !/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
};

// Preview-only: tickets remain in memory. authenticatePrincipal must be supplied
// by a trusted server boundary; never pass caller-controlled identity claims here.
export class ApprovalGate {
  #tickets = new Map();
  #authenticatePrincipal;
  #ledger;

  constructor({ ttlMs = 60000, maxTtlMs = 300000, clock = () => Date.now(), authenticatePrincipal = () => null, ledger = null } = {}) {
    if (!Number.isInteger(ttlMs) || !Number.isInteger(maxTtlMs) || ttlMs < 1 || maxTtlMs < 1 || ttlMs > maxTtlMs) throw new Error("INVALID_TTL");
    if (typeof authenticatePrincipal !== "function") throw new Error("INVALID_AUTHENTICATOR");
    this.ttlMs = ttlMs;
    this.clock = clock;
    if (ledger !== null && (!ledger || typeof ledger.createTicket !== "function" || typeof ledger.consumeTicket !== "function")) throw new Error("INVALID_LEDGER");
    this.#authenticatePrincipal = authenticatePrincipal;
    this.#ledger = ledger;
  }

  createTicket(payload) {
    let digest;
    try { digest = fingerprint(payload); } catch { throw new Error("INVALID_PAYLOAD"); }
    const ticketId = randomUUID();
    const now = this.clock();
    if (!Number.isFinite(now)) throw new Error("INVALID_CLOCK");
    const expiresAt = now + this.ttlMs;
    if (!Number.isFinite(expiresAt)) throw new Error("INVALID_CLOCK");
    if (this.#ledger) this.#ledger.createTicket({ ticketId, fingerprint: digest, createdAt: now, expiresAt });
    else this.#tickets.set(ticketId, { fingerprint: digest, expiresAt, consumed: false });
    return { ticketId, fingerprint: digest, expiresAt, confirmationPhrase: "APPROVE " + ticketId };
  }

  approve({ ticketId, payload, confirmationPhrase, authContext, idempotencyKey } = {}) {
    const ticket = this.#ledger ? null : this.#tickets.get(ticketId);
    if (!this.#ledger && !ticket) return { approved: false, reason: "TICKET_NOT_FOUND" };
    if (!this.#ledger && ticket.consumed) return { approved: false, reason: "TICKET_ALREADY_USED" };
    const now = this.clock();
    if (!Number.isFinite(now)) return { approved: false, reason: "INVALID_CLOCK" };
    if (!this.#ledger && now >= ticket.expiresAt) return { approved: false, reason: "TICKET_EXPIRED" };

    let principal;
    try { principal = this.#authenticatePrincipal(authContext); } catch {
      return { approved: false, reason: "AUTHENTICATION_REQUIRED" };
    }
    if (!principal || typeof principal.subject !== "string" || !principal.subject.trim()) {
      return { approved: false, reason: "AUTHENTICATION_REQUIRED" };
    }
    if (confirmationPhrase !== "APPROVE " + ticketId) return { approved: false, reason: "CONFIRMATION_MISMATCH" };

    let submittedFingerprint;
    try { submittedFingerprint = fingerprint(payload); } catch {
      return { approved: false, reason: "PAYLOAD_INVALID" };
    }
    if (this.#ledger) {
      try {
        return this.#ledger.consumeTicket({
          ticketId, fingerprint: submittedFingerprint, confirmationPhrase,
          approvedBy: principal.subject, now, idempotencyKey: idempotencyKey ?? randomUUID()
        });
      } catch {
        return { approved: false, reason: "LEDGER_UNAVAILABLE" };
      }
    }
    if (!sameFingerprint(ticket.fingerprint, submittedFingerprint)) return { approved: false, reason: "PAYLOAD_CHANGED" };

    ticket.consumed = true;
    return { approved: true, ticketId, approvedBy: principal.subject, approvedAt: now, fingerprint: ticket.fingerprint };
  }
}
