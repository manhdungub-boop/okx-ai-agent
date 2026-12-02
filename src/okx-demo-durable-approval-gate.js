function fail(code) { throw new Error(code); }
const text=value=>typeof value==="string"&&value.trim().length>0;
const bearer=request=>{
  const value=request?.headers?.get?.("Authorization");
  const match=typeof value==="string"?value.match(/^Bearer ([A-Za-z0-9_.-]{1,16384})$/):null;
  return match?.[1]??null;
};

/**
 * Bridges the verified Google OIDC principal to the Durable Object approval
 * RPC. The Google ID token is forwarded for independent verification by the
 * Durable Object; caller-supplied reviewer identities are never trusted.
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
        !principal.roles.includes("reviewer")) return null;
    const idToken=bearer(request);
    if(!idToken) return null;
    return {subject:principal.subject,idToken};
  }

  async function approve({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({approved:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.approveIntent({
        intentId,fingerprint,confirmationPhrase,reviewer:principal.subject,idToken:principal.idToken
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
        intentId,fingerprint,confirmationPhrase,reviewer:principal.subject,idToken:principal.idToken
      });
    } catch {
      return Object.freeze({rejected:false,reason:"DURABLE_REJECTION_FAILED"});
    }
  }

  return Object.freeze({approve,reject});
}
