import test from "node:test";
import assert from "node:assert/strict";
import { ApprovalGate } from "../src/approval-gate.js";

const principal = { authenticated:true, subject:"preview-reviewer" };
test("requires authenticated human and exact phrase, then consumes once", () => {
  const gate = new ApprovalGate(); const payload = { symbol:"BTC-USDT", side:"buy", quantity:0.01 };
  const ticket = gate.createTicket(payload);
  assert.equal(gate.approve({ticketId:ticket.ticketId,payload,confirmationPhrase:ticket.confirmationPhrase,principal:{authenticated:false,subject:"x"}}).reason,"AUTHENTICATION_REQUIRED");
  const result = gate.approve({ticketId:ticket.ticketId,payload,confirmationPhrase:ticket.confirmationPhrase,principal});
  assert.equal(result.approved,true);
  assert.equal(gate.approve({ticketId:ticket.ticketId,payload,confirmationPhrase:ticket.confirmationPhrase,principal}).reason,"TICKET_ALREADY_USED");
});
test("rejects payload mutation and incorrect phrase", () => {
  const gate = new ApprovalGate(); const payload = { amount:10 }; const ticket = gate.createTicket(payload);
  assert.equal(gate.approve({ticketId:ticket.ticketId,payload:{amount:11},confirmationPhrase:ticket.confirmationPhrase,principal}).reason,"PAYLOAD_CHANGED");
  assert.equal(gate.approve({ticketId:ticket.ticketId,payload,confirmationPhrase:"yes",principal}).reason,"CONFIRMATION_MISMATCH");
});
test("expires tickets", () => {
  let now=100; const gate=new ApprovalGate({ttlMs:10,clock:()=>now}); const payload={x:1}; const ticket=gate.createTicket(payload); now=110;
  assert.equal(gate.approve({ticketId:ticket.ticketId,payload,confirmationPhrase:ticket.confirmationPhrase,principal}).reason,"TICKET_EXPIRED");
});
