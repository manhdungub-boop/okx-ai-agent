const API_BASE = "https://openapi.okx.com";
const ORDER_PATH = "/api/v5/trade/order";
const MAX_RESPONSE_BYTES = 32768;
function fail(code) { throw new Error(code); }
const text = value => typeof value === "string" && value.trim().length > 0;

async function readJson(response) {
  if (!response || response.status !== 200 || response.ok !== true) fail("OKX_DEMO_ORDER_HTTP_UNRESOLVED");
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail("OKX_DEMO_ORDER_CONTENT_TYPE_INVALID");
  const length = response.headers?.get?.("content-length");
  if (length !== null && length !== undefined) {
    const n = Number(length);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_RESPONSE_BYTES) fail("OKX_DEMO_ORDER_RESPONSE_TOO_LARGE");
  }
  const reader = response.body?.getReader?.();
  if (!reader) fail("OKX_DEMO_ORDER_RESPONSE_INVALID");
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail("OKX_DEMO_ORDER_RESPONSE_INVALID");
      if (value.byteLength > MAX_RESPONSE_BYTES - totalBytes) {
        try { await reader.cancel(); } catch {}
        fail("OKX_DEMO_ORDER_RESPONSE_TOO_LARGE");
      }
      totalBytes += value.byteLength;
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { fail("OKX_DEMO_ORDER_RESPONSE_INVALID"); }
}

/**
 * The only network write client in the Preview execution path.
 * Exactly one POST is possible per durable SUBMITTING claim; every ambiguous
 * outcome is UNKNOWN and must be resolved by read-only clOrdId reconciliation.
 */
export function createOkxDemoExecutionClient({
  mode, writeEnabled, signer, signerAuthority, ledger, getReconciledState, getLeverageInfo,
  policy, fetchImpl = globalThis.fetch, timeoutMs = 8000,
  clock = () => Date.now()
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (writeEnabled !== true) fail("DEMO_ORDER_WRITES_DISABLED");
  if (!signer || signer.mode !== "demo" || signer.writeEnabled !== true ||
      typeof signer.signOrder !== "function" ||
      !signerAuthority || typeof signerAuthority !== "object" ||
      !ledger || !["getIntent","claimSubmission","recordSubmissionOutcome","markPostStarted","recordPreflightFailure"].every(k => typeof ledger[k] === "function") ||
      typeof getReconciledState !== "function" || typeof getLeverageInfo !== "function" || !policy ||
      typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_DEMO_EXECUTION_CLIENT");
  }

  async function submitApprovedIntent({ intentId, fingerprint } = {}) {
    if (!text(intentId) || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) {
      fail("INVALID_SUBMISSION_REQUEST");
    }
    const intent = await ledger.getIntent(intentId);
    if (!intent || intent.state !== "APPROVED" || intent.fingerprint !== fingerprint) {
      fail("APPROVED_INTENT_REQUIRED");
    }
    const proposal = intent.proposal;
    if (!proposal || proposal.mode !== "demo" || proposal.product !== "SWAP" ||
        proposal.accountScopeId === undefined || !text(proposal.orderBodyJson) ||
        !text(proposal.clientOrderId)) fail("APPROVED_DEMO_PROPOSAL_INVALID");

    // Fresh read-only account state is gathered before the atomic ledger claim.
    const state = await getReconciledState();
    if (!state || state.mode !== "demo" || state.readOnly !== true ||
        state.source !== "OKX_DEMO_RECONCILIATION" ||
        !Number.isSafeInteger(state.accountSnapshotTimestamp) ||
        typeof state.equityUsdt !== "number" || !Number.isFinite(state.equityUsdt) || state.equityUsdt <= 0 ||
        !Array.isArray(state.openPositions)) fail("FRESH_DEMO_RISK_STATE_REQUIRED");
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_EXECUTION_CLOCK");
    if (!Number.isSafeInteger(proposal.marketDataTimestamp) ||
        !Number.isSafeInteger(policy.maxMarketDataAgeMs) || policy.maxMarketDataAgeMs < 1 ||
        proposal.marketDataTimestamp > now || now - proposal.marketDataTimestamp > policy.maxMarketDataAgeMs) {
      fail("APPROVED_MARKET_DATA_STALE");
    }
    const leverageResult = await getLeverageInfo(proposal.instrumentId);
    if (!leverageResult || leverageResult.mode !== "demo" || leverageResult.readOnly !== true ||
        leverageResult.source !== "OKX_DEMO_PRIVATE_REST" || !Array.isArray(leverageResult.data)) fail("UNTRUSTED_LEVERAGE_RESPONSE");
    const expectedPosSide = proposal.positionMode === "net_mode" ? "net" :
      proposal.positionMode === "long_short_mode" && ["long","short"].includes(proposal.direction) ? proposal.direction : null;
    if (!expectedPosSide) fail("POSITION_MODE_INVALID");
    const matchingLeverage = leverageResult.data.filter(row => row && row.instId === proposal.instrumentId &&
      row.mgnMode === "isolated" && row.posSide === expectedPosSide);
    if (matchingLeverage.length !== 1 || typeof matchingLeverage[0].lever !== "string" ||
        !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(matchingLeverage[0].lever) ||
        Number(matchingLeverage[0].lever) !== proposal.leverage) fail("LEVERAGE_CONFIGURATION_MISMATCH");
    const claim = await ledger.claimSubmission({
      intentId, fingerprint,
      reconciledState:{observedAt:state.accountSnapshotTimestamp,equityUsdt:state.equityUsdt,openPositions:state.openPositions},
      policy, now
    });
    if (!claim?.claimed || claim.state !== "SUBMITTING" || claim.clOrdId !== proposal.clientOrderId) {
      return Object.freeze({submitted:false,status:claim?.reason || "SUBMISSION_CLAIM_REJECTED"});
    }

    let signed;
    try {
      signed = await signer.signOrder({
        method:"POST",path:ORDER_PATH,body:proposal.orderBodyJson,
        proposal:{
          instrumentId:proposal.instrumentId,direction:proposal.direction,
          contracts:proposal.sz,entryPrice:proposal.px,markPrice:proposal.markPrice,
          stopLossPrice:proposal.slTriggerPx,takeProfitPrice:proposal.tpTriggerPx,
          clientOrderId:proposal.clientOrderId,attachAlgoClientOrderId:proposal.algoClientOrderId,
          marginMode:proposal.marginMode,orderType:proposal.orderType
        },
        authority:signerAuthority
      });
      if (!signed || signed.mode !== "demo" || signed.writeEnabled !== true ||
          signed.method !== "POST" || signed.path !== ORDER_PATH ||
          signed.body !== proposal.orderBodyJson ||
          signed.headers?.["x-simulated-trading"] !== "1" ||
          signed.headers?.["content-type"] !== "application/json" ||
          !text(signed.headers?.["OK-ACCESS-KEY"]) ||
          !text(signed.headers?.["OK-ACCESS-SIGN"]) ||
          !text(signed.headers?.["OK-ACCESS-TIMESTAMP"]) ||
          !text(signed.headers?.["OK-ACCESS-PASSPHRASE"])) {
        fail("SIGNED_DEMO_REQUEST_INVARIANT_FAILED");
      }
    } catch {
      // The durable claim already exists. Keep its reservation and resolve it
      // through the same read-only clOrdId path rather than inventing a
      // terminal rejection state that the exchange has not independently proved.
      await ledger.recordPreflightFailure({intentId,reason:"LOCAL_SIGNING_OR_REQUEST_VALIDATION_FAILED",now:clock()});
      return Object.freeze({submitted:false,status:"LOCAL_PREFLIGHT_FAILED_NO_EXCHANGE_REQUEST",intentId});
    }

    // The ledger samples its own clock and rechecks approval expiry, market-data
    // freshness, and the account freeze in the same transaction as the POST marker.
    // No caller-supplied timestamp can weaken this final irreversible-boundary check.
    let postMarker;
    try {
      postMarker = await ledger.markPostStarted({intentId});
    } catch(error) {
      // These errors are definite transaction denials: the marker did not
      // commit, so the exchange POST is provably not allowed to start.
      const definiteDenials=new Set([
        "POST_START_MARKER_NOT_ALLOWED","ACCOUNT_SCOPE_FROZEN",
        "APPROVAL_EXPIRED_AT_POST_BOUNDARY","MARKET_DATA_STALE_AT_POST_BOUNDARY",
        "STORED_SUBMISSION_CONTEXT_INVALID"
      ]);
      if(!definiteDenials.has(error?.message)) throw error;
      await ledger.recordPreflightFailure({
        intentId,reason:"POST_START_MARKER_DENIED_BEFORE_EXCHANGE_REQUEST",now:clock()
      });
      return Object.freeze({submitted:false,status:"LOCAL_PREFLIGHT_FAILED_NO_EXCHANGE_REQUEST",intentId});
    }
    if (!postMarker?.marked) {
      await ledger.recordPreflightFailure({
        intentId,reason:"POST_START_MARKER_DENIED_BEFORE_EXCHANGE_REQUEST",now:clock()
      });
      return Object.freeze({submitted:false,status:"LOCAL_PREFLIGHT_FAILED_NO_EXCHANGE_REQUEST",intentId});
    }

    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("OKX_DEMO_ORDER_TIMEOUT"));
        }, timeoutMs);
      });
      const operation = (async () => {
        const response = await fetchImpl(API_BASE + ORDER_PATH, {
          method:"POST",headers:signed.headers,body:signed.body,
          redirect:"error",signal:controller.signal
        });
        return await readJson(response);
      })();
      const body = await Promise.race([operation, timeout]);
      if (!body || typeof body.code !== "string" || !Array.isArray(body.data) || body.data.length !== 1) {
        fail("OKX_DEMO_ORDER_RESPONSE_INVALID");
      }
      const result = body.data[0];
      if (body.code === "0" && result?.sCode === "0" &&
          result.clOrdId === proposal.clientOrderId && text(result.ordId)) {
        await ledger.recordSubmissionOutcome({
          intentId,outcome:"ACKNOWLEDGED",exchangeOrderId:result.ordId,now:clock()
        });
        return Object.freeze({submitted:true,status:"ACKNOWLEDGED",intentId,exchangeOrderId:result.ordId});
      }
      if (body.code !== "0" || (typeof result?.sCode === "string" && result.sCode !== "0")) {
        // Even an exchange error is reconciled by clOrdId before reservation
        // release; this keeps all post-start outcomes on the same safe path.
        await ledger.recordSubmissionOutcome({intentId,outcome:"UNKNOWN",now:clock()});
        return Object.freeze({submitted:false,status:"EXCHANGE_REJECTION_REQUIRES_READ_ONLY_RECONCILIATION",intentId});
      }
      fail("OKX_DEMO_ORDER_RESPONSE_AMBIGUOUS");
    } catch {
      // Once fetch has started, any timeout, disconnect, malformed response, or
      // body-read failure is ambiguous. Never send a second POST automatically.
      try {
        await ledger.recordSubmissionOutcome({intentId,outcome:"UNKNOWN",now:clock()});
      } catch(outcomeError) {
        // Recovery may have already moved the durable intent to UNKNOWN while
        // this POST was in flight. Confirm that state before returning; never
        // overwrite it or retry the exchange request.
        const recovered=await ledger.getIntent(intentId);
        if(recovered?.state!=="UNKNOWN") throw outcomeError;
      }
      return Object.freeze({
        submitted:false,status:"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION",
        intentId
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({mode:"demo",writeEnabled:true,submitApprovedIntent});
}
