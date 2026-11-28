import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const migrationPath = fileURLToPath(new URL("../migrations/001_approval_ledger.sql", import.meta.url));
const migrationSql = readFileSync(migrationPath, "utf8");
const validFingerprint = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validText = value => typeof value === "string" && value.trim().length > 0;

export class SqliteApprovalLedger {
  #db;

  constructor({ filename, initialize = true } = {}) {
    if (!validText(filename) || typeof initialize !== "boolean") throw new Error("INVALID_DATABASE_CONFIGURATION");
    this.#db = new DatabaseSync(filename);
    this.#db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    // Schema/WAL initialization is a one-time setup operation. Existing worker
    // processes open the already-initialized database without attempting to
    // change journal mode or rerun DDL while peer connections are active.
    if (initialize) {
      this.#db.exec("PRAGMA journal_mode = WAL;");
      this.#db.exec(migrationSql);
    }
  }

  close() {
    this.#db.close();
  }

  #transaction(operation) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #audit({ ticketId = null, eventType, occurredAt, actor = null, fingerprint = null, idempotencyKey = null, details = {} }) {
    this.#db.prepare(`
      INSERT INTO approval_audit
        (event_id, ticket_id, event_type, occurred_at, actor, payload_fingerprint, idempotency_key, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), ticketId, eventType, occurredAt, actor, fingerprint, idempotencyKey, JSON.stringify(details));
  }

  createTicket({ ticketId, fingerprint, createdAt, expiresAt } = {}) {
    if (!validText(ticketId) || !validFingerprint(fingerprint) ||
        !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(expiresAt) || expiresAt <= createdAt) {
      throw new Error("INVALID_TICKET");
    }
    return this.#transaction(() => {
      this.#db.prepare(`
        INSERT INTO approval_tickets (ticket_id, payload_fingerprint, created_at, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(ticketId, fingerprint, createdAt, expiresAt);
      this.#audit({ ticketId, eventType: "created", occurredAt: createdAt, fingerprint });
      return { created: true, ticketId, expiresAt };
    });
  }

  consumeTicket({ ticketId, fingerprint, confirmationPhrase, approvedBy, now, idempotencyKey } = {}) {
    if (!validText(ticketId) || !validFingerprint(fingerprint) || !validText(approvedBy) ||
        !validText(idempotencyKey) || !Number.isSafeInteger(now)) {
      throw new Error("INVALID_APPROVAL_REQUEST");
    }

    return this.#transaction(() => {
      const prior = this.#db.prepare(`
        SELECT ticket_id, actor, occurred_at, payload_fingerprint
        FROM approval_audit WHERE idempotency_key = ? AND event_type = 'approved'
      `).get(idempotencyKey);
      if (prior) {
        if (prior.ticket_id === ticketId && prior.actor === approvedBy && prior.payload_fingerprint === fingerprint) {
          return { approved: true, ticketId, approvedBy, approvedAt: prior.occurred_at, fingerprint, idempotentReplay: true };
        }
        return { approved: false, reason: "IDEMPOTENCY_KEY_REUSED" };
      }

      const ticket = this.#db.prepare("SELECT * FROM approval_tickets WHERE ticket_id = ?").get(ticketId);
      if (!ticket) {
        this.#audit({ ticketId, eventType: "rejected", occurredAt: now, actor: approvedBy, fingerprint, details: { reason: "TICKET_NOT_FOUND" } });
        return { approved: false, reason: "TICKET_NOT_FOUND" };
      }
      if (ticket.consumed_at !== null) {
        this.#audit({ ticketId, eventType: "replay", occurredAt: now, actor: approvedBy, fingerprint, details: { reason: "TICKET_ALREADY_USED" } });
        return { approved: false, reason: "TICKET_ALREADY_USED" };
      }
      if (now >= ticket.expires_at) {
        this.#audit({ ticketId, eventType: "expired", occurredAt: now, actor: approvedBy, fingerprint, details: { reason: "TICKET_EXPIRED" } });
        return { approved: false, reason: "TICKET_EXPIRED" };
      }
      if (confirmationPhrase !== "APPROVE " + ticketId || ticket.payload_fingerprint !== fingerprint) {
        const reason = confirmationPhrase !== "APPROVE " + ticketId ? "CONFIRMATION_MISMATCH" : "PAYLOAD_CHANGED";
        this.#audit({ ticketId, eventType: "rejected", occurredAt: now, actor: approvedBy, fingerprint, details: { reason } });
        return { approved: false, reason };
      }

      const update = this.#db.prepare(`
        UPDATE approval_tickets
        SET consumed_at = ?, approved_by = ?, approval_idempotency_key = ?
        WHERE ticket_id = ? AND consumed_at IS NULL AND expires_at > ? AND payload_fingerprint = ?
      `).run(now, approvedBy, idempotencyKey, ticketId, now, fingerprint);
      if (Number(update.changes) !== 1) {
        this.#audit({ ticketId, eventType: "replay", occurredAt: now, actor: approvedBy, fingerprint, details: { reason: "ATOMIC_CONSUME_FAILED" } });
        return { approved: false, reason: "ATOMIC_CONSUME_FAILED" };
      }
      this.#audit({ ticketId, eventType: "approved", occurredAt: now, actor: approvedBy, fingerprint, idempotencyKey });
      return { approved: true, ticketId, approvedBy, approvedAt: now, fingerprint, idempotentReplay: false };
    });
  }

  getAuditEvents(ticketId) {
    if (!validText(ticketId)) throw new Error("INVALID_TICKET_ID");
    return this.#db.prepare(`
      SELECT event_id, ticket_id, event_type, occurred_at, actor, payload_fingerprint, idempotency_key, details_json
      FROM approval_audit WHERE ticket_id = ? ORDER BY occurred_at, event_id
    `).all(ticketId).map(row => ({ ...row, details: JSON.parse(row.details_json), details_json: undefined }));
  }
}
