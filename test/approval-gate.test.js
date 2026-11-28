import test from "node:test";
import assert from "node:assert/strict";
import { ApprovalGate } from "../src/approval-gate.js";

const principal = { subject: "preview-reviewer" };
const authenticate = token => token === "valid-session" ? principal : null;
const createGate = options => new ApprovalGate({ ...options, authenticatePrincipal: authenticate });

test("trusted authenticator resolves reviewer and approval is one-time", () => {
  const gate = createGate();
  const payload = { symbol: "BTC-USDT" };
  const ticket = gate.createTicket(payload);
  assert.equal(gate.approve({ ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase, authContext: "invalid" }).reason, "AUTHENTICATION_REQUIRED");
  const approved = gate.approve({ ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase, authContext: "valid-session" });
  assert.equal(approved.approved, true);
  assert.equal(approved.approvedBy, "preview-reviewer");
  assert.equal(gate.approve({ ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase, authContext: "valid-session" }).reason, "TICKET_ALREADY_USED");
});

test("caller-supplied principal fields cannot authenticate a reviewer", () => {
  const gate = createGate();
  const payload = { symbol: "BTC-USDT" };
  const ticket = gate.createTicket(payload);
  assert.equal(gate.approve({
    ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase,
    principal: { authenticated: true, subject: "attacker" }
  }).reason, "AUTHENTICATION_REQUIRED");
});

test("payload tampering and phrase mismatch rejected", () => {
  const gate = createGate();
  const payload = { qty: 1 };
  const ticket = gate.createTicket(payload);
  assert.equal(gate.approve({ ticketId: ticket.ticketId, payload: { qty: 2 }, confirmationPhrase: ticket.confirmationPhrase, authContext: "valid-session" }).reason, "PAYLOAD_CHANGED");
  assert.equal(gate.approve({ ticketId: ticket.ticketId, payload, confirmationPhrase: "yes", authContext: "valid-session" }).reason, "CONFIRMATION_MISMATCH");
});

test("canonical fingerprint ignores object key order", () => {
  const gate = createGate();
  const ticket = gate.createTicket({ z: 2, nested: { b: 2, a: 1 }, a: 1 });
  const result = gate.approve({
    ticketId: ticket.ticketId,
    payload: { a: 1, nested: { a: 1, b: 2 }, z: 2 },
    confirmationPhrase: ticket.confirmationPhrase,
    authContext: "valid-session"
  });
  assert.equal(result.approved, true);
});

test("expired ticket rejected", () => {
  let now = 10;
  const gate = createGate({ ttlMs: 10, clock: () => now });
  const payload = { x: 1 };
  const ticket = gate.createTicket(payload);
  now = 20;
  assert.equal(gate.approve({ ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase, authContext: "valid-session" }).reason, "TICKET_EXPIRED");
});

test("invalid and cyclic payloads rejected", () => {
  const gate = createGate();
  assert.throws(() => gate.createTicket(null), /INVALID_PAYLOAD/);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => gate.createTicket(cyclic), /INVALID_PAYLOAD/);
});

test("authenticator exception fails closed", () => {
  const gate = new ApprovalGate({ authenticatePrincipal: () => { throw new Error("auth provider unavailable"); } });
  const payload = { x: 1 };
  const ticket = gate.createTicket(payload);
  assert.equal(gate.approve({ ticketId: ticket.ticketId, payload, confirmationPhrase: ticket.confirmationPhrase, authContext: "anything" }).reason, "AUTHENTICATION_REQUIRED");
});

test("invalid TTL and authenticator configuration rejected", () => {
  assert.throws(() => new ApprovalGate({ ttlMs: 0 }), /INVALID_TTL/);
  assert.throws(() => new ApprovalGate({ authenticatePrincipal: null }), /INVALID_AUTHENTICATOR/);
});
