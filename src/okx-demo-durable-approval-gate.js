function fail(code) { throw new Error(code); }
const text=value=>typeof value==="string"&&value.trim().length>0;

/**
 * Bridges a verified Cloudflare Access request to the Durable Object approval
 * RPC. The reviewer identity is derived only from the authenticator result;
 * caller-supplied reviewer strings are ignored.
 */
export function createOkxDemoDurableApprovalGate({ledger,authenticateRequest}={}) {
  if(!ledger||typeof ledger.approveIntent!=="function"||typeof ledger.rejectIntent!=="function"||
      typeof authenticateRequest!=="function") fail("INVALID_DURABLE_APPROVAL_GATE");

  async function principalFor(request) {
    if(!request||typeof request.headers?.get!=="function") return null;
    let principal;
    try { principal=await authenticateRequest(request); }
    catch { return null; }
    if(!principal||!text(principal.subject)||!text(principal.reviewer)) return null;
    return principal;
  }

  async function approve({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({approved:false,reason:"AUTHENTICATION_REQUIRED"});
    const accessToken=request.headers.get("Cf-Access-Jwt-Assertion");
    if(!text(accessToken)) return Object.freeze({approved:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.approveIntent({
        intentId,fingerprint,confirmationPhrase,reviewer:principal.reviewer,accessToken
      });
    } catch {
      return Object.freeze({approved:false,reason:"DURABLE_APPROVAL_FAILED"});
    }
  }

  async function reject({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({rejected:false,reason:"AUTHENTICATION_REQUIRED"});
    const accessToken=request.headers.get("Cf-Access-Jwt-Assertion");
    if(!text(accessToken)) return Object.freeze({rejected:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.rejectIntent({
        intentId,fingerprint,confirmationPhrase,reviewer:principal.reviewer,accessToken
      });
    } catch {
      return Object.freeze({rejected:false,reason:"DURABLE_REJECTION_FAILED"});
    }
  }

  return Object.freeze({approve,reject});
}
