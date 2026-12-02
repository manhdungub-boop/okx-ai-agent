const SUBJECT = "cloudflare-access-owner";
const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 30 * 60 * 1000;
function fail(code) { throw new Error(code); }
function base64Url(bytes) {
 const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
 let out="";
 for(let i=0;i<bytes.length;i+=3){
  const a=bytes[i],hasB=i+1<bytes.length,hasC=i+2<bytes.length;
  const b=hasB?bytes[i+1]:0,c=hasC?bytes[i+2]:0;
  out+=alphabet[a>>2]+alphabet[((a&3)<<4)|(b>>4)];
  if(hasB)out+=alphabet[((b&15)<<2)|(c>>6)];
  if(hasC)out+=alphabet[c&63];
 }
 return out;
}
async function digestHex(cryptoProvider,value){
 const bytes=new Uint8Array(await cryptoProvider.subtle.digest("SHA-256",new TextEncoder().encode(value)));
 return [...bytes].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
async function sessionSecretForAssertion(cryptoProvider,assertion){
 const digest=new Uint8Array(await cryptoProvider.subtle.digest(
  "SHA-256",new TextEncoder().encode("okx-cloudflare-access-reviewer:v1:"+assertion)
 ));
 return base64Url(digest);
}
const normalizeEmail=value=>typeof value==="string"?value.trim().toLowerCase():"";
/**
 * Converts a Cloudflare Access-authenticated request into a short-lived,
 * DO-verified reviewer session. Cloudflare Access must protect the Worker
 * and restrict its policy to the intended account owner. The email returned
 * by ctx.access.getIdentity() is independently matched to the Preview owner.
 * The assertion is accepted only alongside that platform-supplied identity.
 */
export function createCloudflareAccessReviewerAuthenticator({
 executionLedger,identity,expectedEmail,cryptoProvider=globalThis.crypto,clock=()=>Date.now(),
 subject=SUBJECT
}={}){
 const ownerEmail=normalizeEmail(expectedEmail);
 if(!executionLedger||typeof executionLedger.createReviewerSession!=="function"||
  typeof executionLedger.resolveReviewerSession!=="function"||
  typeof executionLedger.touchReviewerSession!=="function"||
  !ownerEmail||ownerEmail.length>254||normalizeEmail(identity?.email)!==ownerEmail||
  !cryptoProvider?.subtle||typeof cryptoProvider.subtle.digest!=="function"||
  typeof clock!=="function"||typeof subject!=="string"||!subject.trim()||subject.length>256){
  fail("CLOUDFLARE_ACCESS_REVIEWER_CONFIGURATION_INVALID");
 }
 let cached=null;
 return async function authenticateCloudflareAccessReviewer(request){
  if(cached)return cached;
  cached=(async()=>{
   const assertion=request?.headers?.get?.("Cf-Access-Jwt-Assertion");
   if(typeof assertion!=="string"||assertion.length<64||assertion.length>16384)return null;
   const now=clock();
   if(!Number.isSafeInteger(now)||now<=0)return null;
   try{
    const sessionSecret=await sessionSecretForAssertion(cryptoProvider,assertion);
    const sessionHash=await digestHex(cryptoProvider,"okx-google-reviewer-session:v1:"+sessionSecret);
    const session=await executionLedger.resolveReviewerSession({sessionHash,now});
    if(session&&session.subject===subject&&now<session.absoluteExpiresAt&&now<session.idleExpiresAt){
     const touched=await executionLedger.touchReviewerSession({sessionHash});
     if(!touched||touched.subject!==subject)return null;
    }else{
     await executionLedger.createReviewerSession({
      sessionHash,subject,createdAt:now,now,
      absoluteExpiresAt:now+SESSION_ABSOLUTE_MS,
      idleExpiresAt:now+SESSION_IDLE_MS
     });
    }
    const csrfToken=await digestHex(cryptoProvider,"okx-google-reviewer-csrf:v1:"+sessionSecret);
    return Object.freeze({
     subject,roles:Object.freeze(["reviewer"]),sessionSecret,csrfToken,
     authMethod:"cloudflare_access"
    });
   }catch{return null;}
  })();
  return cached;
 };
}
