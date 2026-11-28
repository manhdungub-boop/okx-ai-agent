import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteApprovalLedger } from "../src/sqlite-approval-ledger.js";

const fingerprint = "a".repeat(64);
const makeDb = () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-approval-ledger-"));
  const filename = join(directory, "approvals.sqlite");
  return { directory, filename, open: () => new SqliteApprovalLedger({ filename }) };
};

test("ticket and append-only audit survive closing and reopening the database", () => {
  const temp = makeDb();
  let ledger = temp.open();
  ledger.createTicket({ ticketId: "ticket-1", fingerprint, createdAt: 100, expiresAt: 1000 });
  ledger.close();

  ledger = temp.open();
  const result = ledger.consumeTicket({
    ticketId: "ticket-1", fingerprint, confirmationPhrase: "APPROVE ticket-1",
    approvedBy: "reviewer-1", now: 200, idempotencyKey: "request-1"
  });
  assert.equal(result.approved, true);
  ledger.close();

  ledger = temp.open();
  assert.equal(ledger.consumeTicket({
    ticketId: "ticket-1", fingerprint, confirmationPhrase: "APPROVE ticket-1",
    approvedBy: "reviewer-1", now: 201, idempotencyKey: "request-2"
  }).reason, "TICKET_ALREADY_USED");
  const events = ledger.getAuditEvents("ticket-1");
  assert.deepEqual(events.map(event => event.event_type), ["created", "approved", "replay"]);
  assert.throws(() => ledger.#db);
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("approval is atomic across independent ledger connections", () => {
  const temp = makeDb();
  const first = temp.open();
  const second = temp.open();
  first.createTicket({ ticketId: "ticket-race", fingerprint, createdAt: 100, expiresAt: 1000 });
  const request = {
    ticketId: "ticket-race", fingerprint, confirmationPhrase: "APPROVE ticket-race",
    approvedBy: "reviewer-1", now: 200
  };
  const a = first.consumeTicket({ ...request, idempotencyKey: "race-a" });
  const b = second.consumeTicket({ ...request, idempotencyKey: "race-b" });
  assert.equal(a.approved, true);
  assert.equal(b.approved, false);
  assert.equal(b.reason, "TICKET_ALREADY_USED");
  first.close();
  second.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("same idempotency key safely returns the original approval result", () => {
  const temp = makeDb();
  const ledger = temp.open();
  ledger.createTicket({ ticketId: "ticket-idem", fingerprint, createdAt: 100, expiresAt: 1000 });
  const request = {
    ticketId: "ticket-idem", fingerprint, confirmationPhrase: "APPROVE ticket-idem",
    approvedBy: "reviewer-1", now: 200, idempotencyKey: "stable-request"
  };
  assert.equal(ledger.consumeTicket(request).approved, true);
  const retry = ledger.consumeTicket({ ...request, now: 250 });
  assert.equal(retry.approved, true);
  assert.equal(retry.idempotentReplay, true);
  assert.equal(ledger.getAuditEvents("ticket-idem").filter(event => event.event_type === "approved").length, 1);
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("expiry and payload changes fail closed and are audited", () => {
  const temp = makeDb();
  const ledger = temp.open();
  ledger.createTicket({ ticketId: "ticket-expired", fingerprint, createdAt: 100, expiresAt: 150 });
  assert.equal(ledger.consumeTicket({
    ticketId: "ticket-expired", fingerprint, confirmationPhrase: "APPROVE ticket-expired",
    approvedBy: "reviewer-1", now: 150, idempotencyKey: "expired-request"
  }).reason, "TICKET_EXPIRED");
  ledger.createTicket({ ticketId: "ticket-changed", fingerprint, createdAt: 100, expiresAt: 500 });
  assert.equal(ledger.consumeTicket({
    ticketId: "ticket-changed", fingerprint: "b".repeat(64), confirmationPhrase: "APPROVE ticket-changed",
    approvedBy: "reviewer-1", now: 200, idempotencyKey: "changed-request"
  }).reason, "PAYLOAD_CHANGED");
  assert.deepEqual(ledger.getAuditEvents("ticket-expired").map(event => event.event_type), ["created", "expired"]);
  assert.deepEqual(ledger.getAuditEvents("ticket-changed").map(event => event.event_type), ["created", "rejected"]);
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("database schema blocks audit update and deletion", () => {
  const temp = makeDb();
  const ledger = temp.open();
  ledger.createTicket({ ticketId: "ticket-audit", fingerprint, createdAt: 100, expiresAt: 500 });
  const events = ledger.getAuditEvents("ticket-audit");
  assert.equal(events.length, 1);
  // Exercise the append-only invariant through a separate SQLite connection.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(temp.filename);
  assert.throws(() => db.prepare("UPDATE approval_audit SET actor = 'tampered' WHERE ticket_id = ?").run("ticket-audit"));
  assert.throws(() => db.prepare("DELETE FROM approval_audit WHERE ticket_id = ?").run("ticket-audit"));
  db.close();
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});
