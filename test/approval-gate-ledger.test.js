import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteApprovalLedger } from "../src/sqlite-approval-ledger.js";
import { ApprovalGate } from "../src/approval-gate.js";

const authenticatePrincipal = context => context === "trusted-review-session" ? { subject: "reviewer-42" } : null;
const makeDb = () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-gate-ledger-"));
  const filename = join(directory, "gate.sqlite");
  return { directory, open: () => new SqliteApprovalLedger({ filename }) };
};

test("ApprovalGate uses durable ledger across gate and database restarts", () => {
  const temp = makeDb();
  const payload = { symbol: "BTC-USDT", side: "buy", quantity: 0.001 };
  let ledger = temp.open();
  const firstGate = new ApprovalGate({ ledger, authenticatePrincipal, clock: () => 100 });
  const ticket = firstGate.createTicket(payload);
  ledger.close();

  ledger = temp.open();
  const restartedGate = new ApprovalGate({ ledger, authenticatePrincipal, clock: () => 200 });
  const result = restartedGate.approve({
    ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase,
    authContext: "trusted-review-session", idempotencyKey: "approve-request-42"
  });
  assert.equal(result.approved, true);
  assert.equal(result.approvedBy, "reviewer-42");
  assert.equal(ledger.getAuditEvents(ticket.ticketId).filter(event => event.event_type === "approved").length, 1);
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("ApprovalGate fails closed when the durable ledger is unavailable", () => {
  const temp = makeDb();
  const ledger = temp.open();
  const gate = new ApprovalGate({ ledger, authenticatePrincipal, clock: () => 100 });
  const payload = { action: "demo-only" };
  const ticket = gate.createTicket(payload);
  ledger.close();
  const result = gate.approve({
    ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase,
    authContext: "trusted-review-session"
  });
  assert.deepEqual(result, { approved: false, reason: "LEDGER_UNAVAILABLE" });
  rmSync(temp.directory, { recursive: true, force: true });
});

test("ApprovalGate rejects an invalid ledger adapter", () => {
  assert.throws(() => new ApprovalGate({ ledger: {} }), /INVALID_LEDGER/);
});
