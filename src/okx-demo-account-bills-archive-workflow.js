const MIN_GENERATION_WAIT_MS = 2 * 60 * 60 * 1000;
const MIN_RETRY_INTERVAL_MS = 2 * 60 * 60 * 1000;
function fail(code) { throw new Error(code); }
function validateTarget(year, quarter, now) {
  if (!Number.isSafeInteger(year) || year < 2021 || year > 9999 ||
      !["Q1","Q2","Q3","Q4"].includes(quarter)) fail("INVALID_ARCHIVE_QUARTER");
  const month=(Number(quarter.slice(1))-1)*3;
  const start=Math.max(Date.UTC(year,month,1),Date.UTC(2021,1,1));
  const currentQuarterStart=Date.UTC(new Date(now).getUTCFullYear(),Math.floor(new Date(now).getUTCMonth()/3)*3,1);
  if(start>=currentQuarterStart)fail("CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE");
}
function safeState(state, year, quarter, type) {
  if (!state) return null;
  if (state.year!==year||state.quarter!==quarter||(state.type??null)!==(type??null)) fail("ARCHIVE_TARGET_IMMUTABLE");
  return state;
}

/**
 * Coordinates one quarterly archive request/check cycle.
 * State is persisted by an injected durable store; expiring fileHref is returned
 * to the caller only and is never stored. No downloader or DB import is invoked.
 */
export async function runOkxDemoAccountBillsArchiveWorkflow({
  mode, accountClient, stateStore, year, quarter, type, action="request",
  retryFailed=false, clock=()=>Date.now()
}={}) {
  if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
  if(!accountClient||typeof accountClient.requestAccountBillsHistoryArchive!=="function"||
     typeof accountClient.getAccountBillsHistoryArchive!=="function"||
     !stateStore||typeof stateStore.get!=="function"||typeof stateStore.save!=="function"||typeof stateStore.claimDailyRequest!=="function") {
    fail("ARCHIVE_WORKFLOW_DEPENDENCIES_REQUIRED");
  }
  if(typeof clock!=="function"||!["request","check"].includes(action))fail("INVALID_ARCHIVE_WORKFLOW_ACTION");
  const now=clock();
  if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_ARCHIVE_WORKFLOW_CLOCK");
  validateTarget(year,quarter,now);
  const current=safeState(await stateStore.get({year,quarter,type:type??null}),year,quarter,type);
  if(action==="request") {
    if(current && current.state!=="FAILED") return Object.freeze({mode:"demo",readOnly:true,...current,requested:false});
    if(current?.state==="FAILED"&&!retryFailed)fail("ARCHIVE_RETRY_REQUIRES_EXPLICIT_APPROVAL");
    if(current && now-current.updatedAt<MIN_RETRY_INTERVAL_MS)fail("ARCHIVE_RETRY_COOLDOWN_ACTIVE");
    const claimed=await stateStore.claimDailyRequest({now,maxRequests:12});
    if(claimed!==true)fail("ARCHIVE_DAILY_REQUEST_LIMIT_REACHED");
    const response=await accountClient.requestAccountBillsHistoryArchive({year,quarter,...(type===undefined?{}:{type})});
    if(response?.mode!=="demo"||response?.readOnly!==true||!Array.isArray(response.data)||response.data.length!==1)fail("ARCHIVE_REQUEST_ENVELOPE_INVALID");
    const existed=response.data[0].result==="true";
    const state=Object.freeze({year,quarter,type:type??null,state:existed?"REQUESTED_EXISTING":"GENERATING",
      requestedAt:now,updatedAt:now,checkAfter:existed?now:now+MIN_GENERATION_WAIT_MS});
    await stateStore.save(state);
    return Object.freeze({mode:"demo",readOnly:true,...state,requested:true});
  }
  if(!current)fail("ARCHIVE_REQUEST_REQUIRED");
  if(current.state==="FAILED")fail("ARCHIVE_REQUEST_FAILED_REQUIRES_EXPLICIT_RETRY");
  const wasReady=current.state==="READY";
  if(!wasReady && now<current.checkAfter)return Object.freeze({mode:"demo",readOnly:true,...current,waiting:true});
  const response=await accountClient.getAccountBillsHistoryArchive({year,quarter,...(type===undefined?{}:{type})});
  if(response?.mode!=="demo"||response?.readOnly!==true||!Array.isArray(response.data)||response.data.length!==1)fail("ARCHIVE_STATUS_ENVELOPE_INVALID");
  const result=response.data[0];
  if(wasReady && result.state!=="finished") fail("ARCHIVE_READY_STATUS_REGRESSED");
  if(result.state==="ongoing") {
    const state=Object.freeze({...current,state:"GENERATING",updatedAt:now,checkAfter:now+MIN_GENERATION_WAIT_MS});
    await stateStore.save(state);
    return Object.freeze({mode:"demo",readOnly:true,...state,waiting:true});
  }
  if(result.state==="failed") {
    const state=Object.freeze({...current,state:"FAILED",updatedAt:now,checkAfter:null});
    await stateStore.save(state);
    return Object.freeze({mode:"demo",readOnly:true,...state,retryRequiresExplicitApproval:true});
  }
  if(result.state!=="finished"||typeof result.fileHref!=="string"||!result.fileHref)fail("ARCHIVE_STATUS_INVALID");
  const state=Object.freeze({...current,state:"READY",updatedAt:now,checkAfter:null});
  await stateStore.save(state);
  return Object.freeze({mode:"demo",readOnly:true,...state,fileHref:result.fileHref,fileHrefExpiresInMs:19800000});
}
