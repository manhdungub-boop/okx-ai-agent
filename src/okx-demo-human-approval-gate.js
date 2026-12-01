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
      !ledger || typeof ledger.approveIntent !== "function" || typeof ledger.rejectIntent !== "function" ||
      typeof clock !== "function") fail("INVALID_HUMAN_APPROVAL_CONFIGURATION");

  async function reviewerFor(request) {
    const principal = await authenticateRequest(request);
    if (!principal || typeof principal.subject !== "string" || !principal.subject.trim() ||
        !Array.isArray(principal.roles) || !principal.roles.includes("reviewer")) {
      fail("REVIEWER_AUTHENTICATION_REQUIRED");
    }
    const accessToken = request?.headers?.get?.("Cf-Access-Jwt-Assertion");
    if (typeof accessToken !== "string" || !accessToken.trim()) {
      fail("REVIEWER_ACCESS_TOKEN_REQUIRED");
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_APPROVAL_CLOCK");
    return { reviewer:principal.subject, accessToken, now };
  }
  function validate(input) {
    if (!input?.request || typeof input.intentId !== "string" || !input.intentId.trim() ||
        typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint) ||
        typeof input.confirmationPhrase !== "string") fail("INVALID_HUMAN_APPROVAL_REQUEST");
  }
  return Object.freeze({
    async approve(input = {}) {
      validate(input);
      const {reviewer,accessToken,now}=await reviewerFor(input.request);
      return ledger.approveIntent({
        intentId:input.intentId,fingerprint:input.fingerprint,
        confirmationPhrase:input.confirmationPhrase,reviewer,accessToken,now
      });
    },
    async reject(input = {}) {
      validate(input);
      const {reviewer,accessToken,now}=await reviewerFor(input.request);
      return ledger.rejectIntent({
        intentId:input.intentId,fingerprint:input.fingerprint,
        confirmationPhrase:input.confirmationPhrase,reviewer,accessToken,now
      });
    }
  });
}
