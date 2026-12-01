function fail(code) { throw new Error(code); }

/**
 * Server-side OIDC approval boundary. The authenticator must verify the JWT
 * signature, issuer, audience, expiry, and reviewer role before this gate
 * supplies the authenticated subject to the durable one-time ledger consume.
 * Never expose this function through a public route without CSRF/origin and
 * request-binding controls.
 */
export function createOkxDemoHumanApprovalGate({ authenticateRequest, ledger, clock = () => Date.now() } = {}) {
  if (typeof authenticateRequest !== "function" ||
      !ledger || typeof ledger.approveIntent !== "function" ||
      typeof clock !== "function") fail("INVALID_HUMAN_APPROVAL_CONFIGURATION");

  return Object.freeze({
    async approve({ request, intentId, fingerprint, confirmationPhrase } = {}) {
      if (!request || typeof intentId !== "string" || !intentId.trim() ||
          typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint) ||
          typeof confirmationPhrase !== "string") fail("INVALID_HUMAN_APPROVAL_REQUEST");
      const principal = await authenticateRequest(request);
      if (!principal || typeof principal.subject !== "string" || !principal.subject.trim() ||
          !Array.isArray(principal.roles) || !principal.roles.includes("reviewer")) {
        fail("REVIEWER_AUTHENTICATION_REQUIRED");
      }
      const now = clock();
      if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_APPROVAL_CLOCK");
      return ledger.approveIntent({
        intentId, fingerprint, confirmationPhrase,
        reviewer: principal.subject, now
      });
    }
  });
}
