import { createServer } from "node:http";
import { ApprovalGate } from "./approval-gate.js";
import { evaluateProposal, DEFAULT_POLICY } from "./risk-engine.js";

const MAX_BODY_BYTES = 16 * 1024;
const json = (res, status, body) => {
  const encoded = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(encoded),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  });
  res.end(encoded);
};

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
    const error = new Error("JSON_REQUIRED");
    error.statusCode = 415;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("BODY_TOO_LARGE");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch {
    const error = new Error("INVALID_JSON");
    error.statusCode = 400;
    throw error;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    const error = new Error("INVALID_JSON_OBJECT");
    error.statusCode = 400;
    throw error;
  }
  return value;
}

const validPrincipal = principal =>
  principal && typeof principal.subject === "string" && principal.subject.trim() &&
  Array.isArray(principal.roles) && principal.roles.includes("reviewer");

export function createPreviewServer({
  ledger,
  authenticateRequest,
  getRiskState,
  getDemoPerformance = null,
  policy = DEFAULT_POLICY,
  evaluateRisk = (proposal, state, activePolicy, now) => evaluateProposal(proposal, state, activePolicy, now),
  clock = () => Date.now(),
  ttlMs = 60000
} = {}) {
  if (!ledger || typeof ledger.createTicket !== "function" || typeof ledger.consumeTicket !== "function") {
    throw new Error("DURABLE_LEDGER_REQUIRED");
  }
  if (typeof authenticateRequest !== "function" || typeof getRiskState !== "function" || typeof clock !== "function") {
    throw new Error("INVALID_SERVER_DEPENDENCY");
  }

  // This pass-through resolver is safe only because this gate is private to this
  // server factory and receives a principal returned by authenticateRequest.
  const gate = new ApprovalGate({
    ledger, ttlMs, clock,
    authenticatePrincipal: principal => validPrincipal(principal) ? { subject: principal.subject } : null
  });

  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.search) return json(res, 400, { error: "QUERY_NOT_SUPPORTED" });
      const isDemoPerformance = url.pathname === "/v1/demo/performance";
      const isCreate = url.pathname === "/v1/tickets";
      const approveMatch = url.pathname.match(/^\/v1\/tickets\/([0-9a-f-]{36})\/approve$/i);
      if (isDemoPerformance && req.method !== "GET") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
      if (!isDemoPerformance && req.method !== "POST") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
      if (!isCreate && !approveMatch && !isDemoPerformance) return json(res, 404, { error: "NOT_FOUND" });

      let principal;
      try { principal = await authenticateRequest(req); } catch {
        return json(res, 503, { error: "AUTHENTICATION_UNAVAILABLE" });
      }
      if (!validPrincipal(principal)) return json(res, 401, { error: "AUTHENTICATION_REQUIRED" });

      if (isDemoPerformance) {
        if (typeof getDemoPerformance !== "function") {
          return json(res, 503, { error: "DEMO_PERFORMANCE_UNAVAILABLE" });
        }
        let report;
        try { report = await getDemoPerformance(); } catch {
          return json(res, 503, { error: "DEMO_PERFORMANCE_UNAVAILABLE" });
        }
        if (!report || report.reportType !== "OKX_DEMO_PERFORMANCE_DASHBOARD" ||
            report.mode !== "demo" || report.readOnly !== true ||
            report.mutatesLedger !== false || report.riskEngineEligible !== false ||
            report.orderExecution !== false) {
          return json(res, 503, { error: "DEMO_PERFORMANCE_UNTRUSTED" });
        }
        return json(res, 200, report);
      }

      const body = await readJson(req);
      if (isCreate) {
        if (!body.proposal || typeof body.proposal !== "object" || Array.isArray(body.proposal)) {
          return json(res, 400, { error: "INVALID_PROPOSAL" });
        }
        const now = clock();
        const state = await getRiskState();
        const risk = evaluateRisk(body.proposal, state, policy, now);
        if (!risk.approved) return json(res, 422, { error: "RISK_REJECTED", reasons: risk.reasons });
        const ticket = gate.createTicket(body.proposal);
        return json(res, 201, {
          ticketId: ticket.ticketId,
          fingerprint: ticket.fingerprint,
          expiresAt: ticket.expiresAt,
          confirmationPhrase: ticket.confirmationPhrase,
          risk: risk.metrics
        });
      }

      const ticketId = approveMatch[1];
      if (!body.proposal || typeof body.proposal !== "object" || Array.isArray(body.proposal) ||
          typeof body.confirmationPhrase !== "string") {
        return json(res, 400, { error: "INVALID_APPROVAL_REQUEST" });
      }
      const now = clock();
      const state = await getRiskState();
      const risk = evaluateRisk(body.proposal, state, policy, now);
      if (!risk.approved) return json(res, 422, { error: "RISK_REJECTED", reasons: risk.reasons });

      const idempotencyKey = req.headers["idempotency-key"];
      if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        return json(res, 400, { error: "IDEMPOTENCY_KEY_REQUIRED" });
      }
      const result = gate.approve({
        ticketId, payload: body.proposal, confirmationPhrase: body.confirmationPhrase,
        authContext: principal, idempotencyKey
      });
      if (!result.approved) return json(res, 409, { error: result.reason });
      return json(res, 200, { approved: true, ticketId, approvedBy: result.approvedBy, approvedAt: result.approvedAt });
    } catch (error) {
      if (error?.statusCode) return json(res, error.statusCode, { error: error.message });
      return json(res, 500, { error: "INTERNAL_ERROR" });
    }
  });

  return { server };
}
