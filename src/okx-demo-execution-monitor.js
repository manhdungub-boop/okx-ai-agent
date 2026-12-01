function fail(code){throw new Error(code);}

/**
 * Bounded scheduled monitor. The ledger performs expiry and abandoned-POST
 * recovery atomically before returning due candidates. Reconciliation is
 * sequential and read-only; this monitor has no order-write capability.
 */
export async function runOkxDemoExecutionMonitor({
 mode,ledger,reconciler,clock=()=>Date.now(),batchSize=5,submissionTimeoutMs=15000
}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!ledger||typeof ledger.listReconciliationCandidates!=="function"||
    !reconciler||typeof reconciler.reconcileIntent!=="function"||
    typeof clock!=="function"||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>10||
    !Number.isSafeInteger(submissionTimeoutMs)||submissionTimeoutMs<1000) {
  fail("INVALID_DEMO_EXECUTION_MONITOR");
 }
 const now=clock();
 if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_MONITOR_CLOCK");
 const candidates=await ledger.listReconciliationCandidates({now,limit:batchSize,submissionTimeoutMs});
 if(!Array.isArray(candidates)||candidates.length>batchSize)fail("INVALID_DURABLE_RECONCILIATION_BATCH");
 const results=[];
 for(const candidate of candidates){
  if(!candidate||typeof candidate.intentId!=="string"||!candidate.intentId.trim()) {
   results.push({status:"ATTENTION_REQUIRED",reason:"INVALID_RECONCILIATION_CANDIDATE"});
   continue;
  }
  try {
   results.push(await reconciler.reconcileIntent(candidate.intentId));
  } catch (error) {
   // Freeze and defer only the failed intent, then continue the bounded read-only batch.
   // If either durable write fails, propagate so the Durable Object alarm runs its
   // broader fail-closed fallback instead of silently dropping the failure.
   await ledger.freezeScope({intentId:candidate.intentId,reason:"MONITOR_FAILED",now});
   await ledger.deferReconciliation({
    intentId:candidate.intentId,reason:"MONITOR_FAILED",now,retryAfterMs:30000
   });
   results.push({
    status:"ATTENTION_REQUIRED",intentId:candidate.intentId,reason:"MONITOR_FAILED"
   });
  }
 }
 const attention=results.some(result=>result?.status==="ATTENTION_REQUIRED");
 return Object.freeze({
  status:attention?"ATTENTION_REQUIRED":results.length?"RECONCILED":"NOT_DUE",
  mode:"demo",readOnly:true,exchangeOrderWrites:false,
  checked:results.length,results:Object.freeze(results)
 });
}
