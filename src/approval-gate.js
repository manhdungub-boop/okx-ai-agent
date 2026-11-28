import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

const fingerprint = payload => createHash("sha256").update(JSON.stringify(payload)).digest("hex");
const equalHex = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
};

// Preview-only in-memory gate. Not durable, not an authentication system, and not an execution adapter.
export class ApprovalGate {
  #tickets = new Map();
  constructor({ ttlMs = 60_000, maxTtlMs = 300_000, clock = () => Date.now() } = {}) {
    if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > maxTtlMs) throw new Error("INVALID_TTL");
    this.ttlMs = ttlMs; this.maxTtlMs = maxTtlMs; this.clock = clock;
  }
  createTicket(payload) {
    if (!payload || typeof payload !== "object") throw new Error("INVALID_PAYLOAD");
    const id = randomUUID(), hash = fingerprint(payload), expiresAt = this.clock() + this.ttlMs;
    this.#tickets.set(id, { hash, expiresAt, consumed: false });
    return { ticketId: id, fingerprint: hash, expiresAt, confirmationPhrase: `APPROVE ${id}` };
  }
  approve({ ticketId, payload, confirmationPhrase, principal }) {
    const t = this.#tickets.get(ticketId);
    if (!t) return { approved: false, reason: "TICKET_NOT_FOUND" };
    if (t.consumed) return { approved: false, reason: "TICKET_ALREADY_USED" };
    if (this.clock() >= t.expiresAt) return { approved: false, reason: "TICKET_EXPIRED" };
    if (!principal?.authenticated || typeof principal.subject !== "string" || !principal.subject) return { approved: false, reason: "AUTHENTICATION_REQUIRED" };
    if (confirmationPhrase !== `APPROVE ${ticketId}`) return { approved: false, reason: "CONFIRMATION_MISMATCH" };
    if (!equalHex(t.hash, fingerprint(payload))) return { approved: false, reason: "PAYLOAD_CHANGED" };
    t.consumed = true;
    return { approved: true, ticketId, approvedBy: principal.subject, approvedAt: this.clock(), fingerprint: t.hash };
  }
}
