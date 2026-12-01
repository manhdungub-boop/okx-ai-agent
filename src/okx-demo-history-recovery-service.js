import { createHash, randomUUID } from "node:crypto";
import {
  canonicalizeRecoveryManifest,
  prepareHistoryRecoveryApproval,
  validateHistoryRecoveryEvidence
} from "./okx-demo-history-recovery-evidence.js";
import {
  normalizeOkxDemoFill,
  normalizeOkxDemoFundingBill
} from "./okx-demo-pnl-normalizer.js";

const STREAMS = new Map([
  ["fills:BTC-USDT-SWAP","okx_demo_fills:BTC-USDT-SWAP"],
  ["fills:ETH-USDT-SWAP","okx_demo_fills:ETH-USDT-SWAP"],
  ["funding:BTC-USDT-SWAP","okx_demo_funding:BTC-USDT-SWAP"],
  ["funding:ETH-USDT-SWAP","okx_demo_funding:ETH-USDT-SWAP"],
  ["account-bills:USDT","okx_demo_account_bills:USDT"]
]);

function fail(code) { throw new Error(code); }

function fingerprint(manifest,evidenceBytes,approvalPayload) {
  return createHash("sha256")
    .update(canonicalizeRecoveryManifest(manifest),"utf8")
    .update(Buffer.from([0]))
    .update(evidenceBytes)
    .update(Buffer.from([0]))
    .update(canonicalizeRecoveryManifest(approvalPayload),"utf8")
    .digest("hex");
}

/**
 * Server-side recovery orchestration. This service must remain unexposed until
 * its authenticatePrincipal dependency is a real, pinned Google OIDC verifier
 * and trusted archive keys/sources are provisioned out-of-band.
 */
export function createOkxDemoHistoryRecoveryService({
  ledger,
  recoveryAuthority,
  authenticatePrincipal,
  trustedKeys,
  trustedSources,
  expectedAccountScope,
  clock=()=>Date.now(),
  ticketTtlMs=300000
}={}) {
  if(recoveryAuthority===undefined||recoveryAuthority===null) fail("RECOVERY_LEDGER_AUTHORITY_REQUIRED");
  if(!ledger||typeof ledger.getIncrementalRefreshState!=="function"||
     typeof ledger.createHistoryRecoveryApprovalTicket!=="function"||
     typeof ledger.approveHistoryRecoveryTicket!=="function"||
     typeof ledger.commitApprovedHistoryRecovery!=="function"||
     typeof ledger.getHistoryRecoveryApprovalTicket!=="function"||
     typeof ledger.getHistoryRecoveryAttestationByIdempotencyKey!=="function") fail("RECOVERY_LEDGER_REQUIRED");
  if(typeof authenticatePrincipal!=="function") fail("RECOVERY_AUTHENTICATOR_REQUIRED");
  if(!Array.isArray(trustedKeys)||trustedKeys.length===0||
     !Array.isArray(trustedSources)||trustedSources.length===0||
     typeof expectedAccountScope!=="string"||!expectedAccountScope.trim()) fail("RECOVERY_TRUST_CONFIGURATION_REQUIRED");
  if(typeof clock!=="function"||!Number.isSafeInteger(ticketTtlMs)||ticketTtlMs<30000||ticketTtlMs>900000)
    fail("RECOVERY_SERVICE_CONFIGURATION_INVALID");

  function prepareEvidence({manifest,evidenceBytes}={}) {
    if(!manifest||!(Buffer.isBuffer(evidenceBytes)||evidenceBytes instanceof Uint8Array))
      fail("RECOVERY_EVIDENCE_INPUT_REQUIRED");
    const streamKey=STREAMS.get(manifest.stream_key);
    if(!streamKey) fail("RECOVERY_STREAM_UNSUPPORTED");
    const refreshState=ledger.getIncrementalRefreshState(streamKey);
    const prepared=prepareHistoryRecoveryApproval({
      manifest,evidenceBytes,trustedKeys,trustedSources,
      expectedAccountScope,refreshState
    });
    return {streamKey,refreshState,prepared,payloadFingerprint:fingerprint(
      manifest,evidenceBytes,prepared.approvalPayload
    )};
  }

  function prepareTicketEvidence(ticket,manifest,evidenceBytes) {
    if(!ticket||!ticket.expectedState) fail("RECOVERY_TICKET_NOT_FOUND");
    const prepared=prepareHistoryRecoveryApproval({
      manifest,evidenceBytes,trustedKeys,trustedSources,
      expectedAccountScope,refreshState:ticket.expectedState
    });
    const validation=validateHistoryRecoveryEvidence({manifest,evidenceBytes,trustedKeys,trustedSources});
    return {
      streamKey:prepared.approvalPayload.streamKey,
      payloadFingerprint:fingerprint(manifest,evidenceBytes,prepared.approvalPayload),
      validation
    };
  }

  function replayRecovery(prior,{ticketId,approvalIdempotencyKey,manifest,evidenceBytes,principal}={}) {
    const ticket=ledger.getHistoryRecoveryApprovalTicket(ticketId);
    if(!ticket||prior.ticketId!==ticketId||
       ticket.issuedApprovalIdempotencyKey!==approvalIdempotencyKey||
       ticket.approvalIdempotencyKey!==approvalIdempotencyKey||
       ticket.approvedBy!==principal.subject||ticket.consumedAt===null||
       ticket.payloadFingerprint!==prior.payloadFingerprint)
      fail("RECOVERY_IDEMPOTENCY_COLLISION");
    const prepared=prepareHistoryRecoveryApproval({
      manifest,evidenceBytes,trustedKeys,trustedSources,expectedAccountScope,
      refreshState:ticket.expectedState
    });
    const value={streamKey:prepared.approvalPayload.streamKey,payloadFingerprint:fingerprint(
      manifest,evidenceBytes,prepared.approvalPayload
    )};
    const validation=validateHistoryRecoveryEvidence({manifest,evidenceBytes,trustedKeys,trustedSources});
    if(value.payloadFingerprint!==prior.payloadFingerprint||
       value.payloadFingerprint!==ticket.payloadFingerprint||
       validation.evidenceSha256!==prior.evidenceSha256||
       manifest.account_scope!==prior.accountScope||
       manifest.coverage.from_bill_id_exclusive!==prior.fromBillIdExclusive||
       manifest.coverage.to_bill_id_inclusive!==prior.toBillIdInclusive||
       validation.rowCount!==prior.rowCount||principal.subject!==prior.reviewerSubject||
       value.streamKey!==prior.streamKey)
      fail("RECOVERY_IDEMPOTENCY_COLLISION");
    if(!Number.isSafeInteger(prior.recoveredRows)||prior.recoveredRows<0)
      fail("RECOVERY_REPLAY_LEGACY_COUNTS_UNAVAILABLE");
    return Object.freeze({attestationId:prior.attestationId,duplicate:true,status:"COMPLETE",
      streamKey:prior.streamKey,recoveredRows:prior.recoveredRows,evidenceRows:prior.rowCount,
      reviewerSubject:prior.reviewerSubject,committedAt:prior.committedAt});
  }

  async function verifiedPrincipal(request) {
    const principal=await authenticatePrincipal(request);
    if(!principal||typeof principal.subject!=="string"||!principal.subject||
       !Array.isArray(principal.roles)||!principal.roles.includes("reviewer"))
      fail("RECOVERY_REVIEWER_AUTHENTICATION_REQUIRED");
    return principal;
  }

  return Object.freeze({
    prepare({manifest,evidenceBytes}={}) {
      const value=prepareEvidence({manifest,evidenceBytes});
      const createdAt=clock();
      if(!Number.isSafeInteger(createdAt)||createdAt<0) fail("RECOVERY_CLOCK_INVALID");
      const ticketId=randomUUID();
      const approvalIdempotencyKey=randomUUID();
      ledger.createHistoryRecoveryApprovalTicket({
        authority:recoveryAuthority,ticketId,payloadFingerprint:value.payloadFingerprint,
        expectedState:value.refreshState,approvalIdempotencyKey,createdAt,expiresAt:createdAt+ticketTtlMs
      });
      return Object.freeze({
        ticketId,approvalIdempotencyKey,payloadFingerprint:value.payloadFingerprint,
        approvalRequired:true,authorizedForRecovery:false,
        streamKey:value.streamKey,approvalPayload:value.prepared.approvalPayload,
        expiresAt:createdAt+ticketTtlMs
      });
    },

    async approve({ticketId,approvalIdempotencyKey,manifest:manifestInput,evidenceBytes:evidenceInput,request,confirmationPhrase}={}) {
      const manifest=manifestInput&&typeof manifestInput==="object"?structuredClone(manifestInput):manifestInput;
      const evidenceBytes=Buffer.isBuffer(evidenceInput)||evidenceInput instanceof Uint8Array?Buffer.from(evidenceInput):evidenceInput;
      const principal=await verifiedPrincipal(request);
      const existingTicket=ledger.getHistoryRecoveryApprovalTicket(ticketId);
      if(existingTicket?.approvedAt!==null&&existingTicket?.approvedAt!==undefined) {
        if(existingTicket.issuedApprovalIdempotencyKey!==approvalIdempotencyKey||
           existingTicket.approvalIdempotencyKey!==approvalIdempotencyKey||
           existingTicket.approvedBy!==principal.subject||existingTicket.consumedAt!==null)
          fail("RECOVERY_APPROVAL_REPLAY_NOT_ALLOWED");
        const replayValue=prepareTicketEvidence(existingTicket,manifest,evidenceBytes);
        if(replayValue.payloadFingerprint!==existingTicket.payloadFingerprint)
          fail("RECOVERY_IDEMPOTENCY_COLLISION");
        const replayAt=clock();
        if(!Number.isSafeInteger(replayAt)||replayAt<0) fail("RECOVERY_CLOCK_INVALID");
        return ledger.approveHistoryRecoveryTicket({
          authority:recoveryAuthority,ticketId,payloadFingerprint:replayValue.payloadFingerprint,principal,
          confirmationPhrase,approvalIdempotencyKey,approvedAt:replayAt
        });
      }
      let value;
      try {
        value=prepareEvidence({manifest,evidenceBytes});
      } catch(error) {
        if(error?.message!=="RECOVERY_GAP_STATE_REQUIRED") throw error;
        const ticket=ledger.getHistoryRecoveryApprovalTicket(ticketId);
        if(!ticket) throw error;
        if(ticket.issuedApprovalIdempotencyKey!==approvalIdempotencyKey||
           ticket.approvalIdempotencyKey!==approvalIdempotencyKey||
           ticket.approvedBy!==principal.subject||ticket.consumedAt!==null)
          fail("RECOVERY_IDEMPOTENCY_COLLISION");
        const prepared=prepareHistoryRecoveryApproval({
          manifest,evidenceBytes,trustedKeys,trustedSources,expectedAccountScope,
          refreshState:ticket.expectedState
        });
        value={streamKey:prepared.approvalPayload.streamKey,payloadFingerprint:fingerprint(
          manifest,evidenceBytes,prepared.approvalPayload
        )};
      }
      const approvedAt=clock();
      if(!Number.isSafeInteger(approvedAt)||approvedAt<0) fail("RECOVERY_CLOCK_INVALID");
      return ledger.approveHistoryRecoveryTicket({
        authority:recoveryAuthority,ticketId,payloadFingerprint:value.payloadFingerprint,principal,
        confirmationPhrase,approvalIdempotencyKey,approvedAt
      });
    },

    async recover({ticketId,approvalIdempotencyKey,manifest:manifestInput,evidenceBytes:evidenceInput,request}={}) {
      // Snapshot caller-owned evidence before authentication can yield to external code.
      const manifest=manifestInput&&typeof manifestInput==="object"?structuredClone(manifestInput):manifestInput;
      const evidenceBytes=Buffer.isBuffer(evidenceInput)||evidenceInput instanceof Uint8Array?Buffer.from(evidenceInput):evidenceInput;
      const principal=await verifiedPrincipal(request);

      // A completed recovery changes HISTORY_GAP to COMPLETE. Resolve an exact
      // persisted replay before requiring the current state to still be a gap.
      const prior=ledger.getHistoryRecoveryAttestationByIdempotencyKey(approvalIdempotencyKey);
      if(prior) return replayRecovery(prior,{ticketId,approvalIdempotencyKey,manifest,evidenceBytes,principal});

      let value;
      try {
        value=prepareEvidence({manifest,evidenceBytes});
      } catch(error) {
        // A concurrent exact request may have persisted the receipt before any
        // preparation failure becomes visible here. Re-read on every error,
        // but return only through replayRecovery's full identity/evidence checks.
        const racedPrior=ledger.getHistoryRecoveryAttestationByIdempotencyKey(approvalIdempotencyKey);
        if(!racedPrior) throw error;
        return replayRecovery(racedPrior,{ticketId,approvalIdempotencyKey,manifest,evidenceBytes,principal});
      }

      const validation=validateHistoryRecoveryEvidence({
        manifest,evidenceBytes,trustedKeys,trustedSources
      });
      let records;
      try { records=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(evidenceBytes)); }
      catch { fail("RECOVERY_EVIDENCE_JSON_INVALID"); }
      if(!Array.isArray(records)||records.length!==validation.rowCount) fail("RECOVERY_EVIDENCE_ROWS_INVALID");
      const kind=manifest.stream_key.split(":")[0];
      const events=kind==="fills" ? records.map(normalizeOkxDemoFill)
        : kind==="funding" ? records.filter(row=>["173","174"].includes(row.subType)).map(normalizeOkxDemoFundingBill)
        : [];
      const committedAt=clock();
      if(!Number.isSafeInteger(committedAt)||committedAt<0) fail("RECOVERY_CLOCK_INVALID");
      return ledger.commitApprovedHistoryRecovery({
        authority:recoveryAuthority,ticketId,payloadFingerprint:value.payloadFingerprint,approvalIdempotencyKey,principal,
        expectedState:value.refreshState,records,events,accountScope:manifest.account_scope,
        evidenceSha256:validation.evidenceSha256,attestationId:"recovery-"+ticketId,
        fromBillIdExclusive:manifest.coverage.from_bill_id_exclusive,
        toBillIdInclusive:manifest.coverage.to_bill_id_inclusive,committedAt
      });
    }
  });
}
