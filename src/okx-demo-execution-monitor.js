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
 if(!ledger||typeof ledger.listReconciliationCandidates!=="function"||typeof ledger.freezeScope!=="function"||
    !reconciler||typeof reconciler.reconcileIntent!=="function"||
    typeof clock!=="function"||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>10||
    !Number.isSafeInteger(submissionTimeoutMs)||submissionTimeoutMs<1000) {
  fail("INVALID_DEMO_EXECUTION_MONITOR");
 }
 const now=clock();
 if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_MONITOR_CLOCK");
 const candidates=await ledger.listReconciliationCandidates({now,limit:batchSize,submissionTimeoutMs});
 if(!Array.isArray(candidates)||candidates.length>batchSize)fail("INVALID_DURABLE_RECONCILIATION_BATCH");
 const results=[],failures=[];
 for(const candidate of candidates){
  if(!candidate||typeof candidate.intentId!=="string"||!candidate.intentId.trim()) {
   results.push({status:"ATTENTION_REQUIRED",reason:"INVALID_RECONCILIATION_CANDIDATE"});
   continue;
  }
  try {
   results.push(await reconciler.reconcileIntent(candidate.intentId));
  } catch(error) {
   failures.push({intentId:candidate.intentId,error});
   // Freeze this intent before attempting the next candidate. Waiting until
   // the batch ends leaves a window in which another request could enter.
   try {
    await ledger.freezeScope({intentId:candidate.intentId,reason:"RECONCILIATION_FAILED",now:clock()});
   } catch(freezeError) {
    failures.push({intentId:candidate.intentId,error:freezeError});
   }
   results.push({status:"ATTENTION_REQUIRED",reason:"RECONCILIATION_FAILED",intentId:candidate.intentId});
  }
 }
 // Attempt every independent candidate before surfacing failures to the DO,
 // which then persists its fail-closed latch and recovery alarm.
 if(failures.length) throw new AggregateError(failures.map(item=>item.error),"RECONCILIATION_BATCH_FAILED");
 const attention=results.some(result=>result?.status==="ATTENTION_REQUIRED");
 return Object.freeze({
  status:attention?"ATTENTION_REQUIRED":results.length?"RECONCILED":"NOT_DUE",
  mode:"demo",readOnly:true,exchangeOrderWrites:false,
  checked:results.length,results:Object.freeze(results)
 });
}
