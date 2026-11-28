import {createHash,randomUUID,timingSafeEqual} from "node:crypto";
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.length===b.length&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
// Preview-only prototype: in-memory state, not durable and not an authentication provider.
export class ApprovalGate{
 #tickets=new Map();
 constructor({ttlMs=60000,maxTtlMs=300000,clock=()=>Date.now()}={}){if(!Number.isInteger(ttlMs)||ttlMs<1||ttlMs>maxTtlMs)throw Error("INVALID_TTL");this.ttlMs=ttlMs;this.clock=clock;}
 createTicket(payload){if(!payload||typeof payload!=="object")throw Error("INVALID_PAYLOAD");const ticketId=randomUUID(),fingerprint=hash(payload),expiresAt=this.clock()+this.ttlMs;this.#tickets.set(ticketId,{fingerprint,expiresAt,consumed:false});return{ticketId,fingerprint,expiresAt,confirmationPhrase:"APPROVE "+ticketId};}
 approve({ticketId,payload,confirmationPhrase,principal}){const t=this.#tickets.get(ticketId);if(!t)return{approved:false,reason:"TICKET_NOT_FOUND"};if(t.consumed)return{approved:false,reason:"TICKET_ALREADY_USED"};if(this.clock()>=t.expiresAt)return{approved:false,reason:"TICKET_EXPIRED"};if(!principal?.authenticated||typeof principal.subject!=="string"||!principal.subject)return{approved:false,reason:"AUTHENTICATION_REQUIRED"};if(confirmationPhrase!=="APPROVE "+ticketId)return{approved:false,reason:"CONFIRMATION_MISMATCH"};if(!same(t.fingerprint,hash(payload)))return{approved:false,reason:"PAYLOAD_CHANGED"};t.consumed=true;return{approved:true,ticketId,approvedBy:principal.subject,approvedAt:this.clock(),fingerprint:t.fingerprint};}
}