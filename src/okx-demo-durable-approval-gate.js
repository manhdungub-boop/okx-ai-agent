function fail(code) { throw new Error(code); }
const text=value=>typeof value==="string"&&value.trim().length>0;

/**
 * Bridges an opaque reviewer session to the isolated Durable Object.
 * The DO independently resolves the session secret and derives the subject.
 */
export function createOkxDemoDurableApprovalGate({ledger,authenticateRequest}={}) {
  if(!ledger||typeof ledger.approveIntent!=="function"||typeof ledger.rejectIntent!=="function"||
      typeof authenticateRequest!=="function") fail("INVALID_DURABLE_APPROVAL_GATE");

  async function principalFor(request) {
    if(!request||typeof request.headers?.get!=="function") return null;
    let principal;
    try { principal=await authenticateRequest(request); }
    catch { return null; }
    if(!principal||!text(principal.subject)||!Array.isArray(principal.roles)||
        !principal.roles.includes("reviewer")||
        typeof principal.sessionSecret!=="string"||! /^[A-Za-z0-9_-]{43}$/.test(principal.sessionSecret)) return null;
    return {subject:principal.subject,sessionSecret:principal.sessionSecret};
  }

  async function approve({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({approved:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.approveIntent({
        intentId,fingerprint,confirmationPhrase,sessionSecret:principal.sessionSecret
      });
    } catch {
      return Object.freeze({approved:false,reason:"DURABLE_APPROVAL_FAILED"});
    }
  }

  async function reject({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({rejected:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.rejectIntent({
        intentId,fingerprint,confirmationPhrase,sessionSecret:principal.sessionSecret
      });
    } catch {
      return Object.freeze({rejected:false,reason:"DURABLE_REJECTION_FAILED"});
    }
  }

  return Object.freeze({approve,reject});
}
