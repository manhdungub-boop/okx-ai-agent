const ALLOWED = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const DECIMAL = /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/;
function fail(code) { throw new Error(code); }
function parseDecimal(value, code="INVALID_DECIMAL") {
  if (typeof value !== "string" || !DECIMAL.test(value)) fail(code);
  const [whole,fraction=""] = value.split(".");
  return { units:BigInt(whole + fraction), scale:fraction.length };
}
function compareDecimal(a,b) {
  const x=parseDecimal(String(a)), y=parseDecimal(String(b)), scale=Math.max(x.scale,y.scale);
  const left=x.units * (10n ** BigInt(scale-x.scale));
  const right=y.units * (10n ** BigInt(scale-y.scale));
  return left < right ? -1 : left > right ? 1 : 0;
}
function subtractDecimal(a,b) {
  const x=parseDecimal(String(a)), y=parseDecimal(String(b)), scale=Math.max(x.scale,y.scale);
  const left=x.units * (10n ** BigInt(scale-x.scale));
  const right=y.units * (10n ** BigInt(scale-y.scale));
  if (left < right) fail("FILLED_SIZE_EXCEEDS_ORDER_SIZE");
  const units=left-right, base=10n ** BigInt(scale);
  const whole=units/base, fraction=(units%base).toString().padStart(scale,"0").replace(/0+$/,"");
  return fraction ? whole.toString()+"."+fraction : whole.toString();
}
function moneyProduct(values) {
  const parts=values.map(value=>parseDecimal(String(value),"INVALID_NOTIONAL_COMPONENT"));
  const product=parts.reduce((total,part)=>total*part.units,1n);
  const scale=parts.reduce((total,part)=>total+part.scale,0);
  const targetScale=8;
  let units;
  if(scale<=targetScale) units=product*(10n**BigInt(targetScale-scale));
  else {
    const divisor=10n**BigInt(scale-targetScale);
    units=(product + divisor/2n)/divisor;
  }
  if(units>BigInt(Number.MAX_SAFE_INTEGER)) fail("NOTIONAL_OVERFLOW");
  return Number(units)/100000000;
}
function numericMoney(value) {
  if(typeof value!=="number"||!Number.isFinite(value)||value<0) fail("POSITION_NOTIONAL_INVALID");
  return Math.round(value*100000000)/100000000;
}
function trusted(result,source) {
  return result?.mode==="demo" && result.readOnly===true && result.source===source && Array.isArray(result.data);
}
function mapOrderState(state) {
  if(state==="live") return "ACKNOWLEDGED";
  if(state==="partially_filled") return "PARTIALLY_FILLED";
  if(state==="filled") return "FILLED";
  if(state==="canceled"||state==="mmp_canceled") return "CANCELED";
  if(state==="order_failed") return "REJECTED";
  fail("UNKNOWN_EXCHANGE_ORDER_STATE");
}
function protectionMatches(algo,proposal,positionContracts) {
  const closingSide=proposal.direction==="long"?"sell":"buy";
  if(!algo || algo.state!=="live" ||
      algo.instId!==proposal.instrumentId || algo.algoClOrdId!==proposal.algoClientOrderId ||
      algo.side!==closingSide || algo.tdMode!=="isolated" ||
      algo.posSide!==(proposal.posSide??"net") ||
      compareDecimal(algo.tpTriggerPx,proposal.tpTriggerPx)!==0 || compareDecimal(algo.slTriggerPx,proposal.slTriggerPx)!==0 ||
      algo.tpTriggerPxType!=="mark" || algo.slTriggerPxType!=="mark" ||
      algo.tpOrdPx!=="-1" || algo.slOrdPx!=="-1" ||
      typeof algo.sz!=="string") return false;
  return compareDecimal(algo.sz,positionContracts)===0;
}

/**
 * Read-only order lifecycle reconciler. It never places, cancels, amends, or
 * hedges orders. Missing/ambiguous observations retain reservations; failures
 * freeze the whole account scope. A flat position after fills is NOT treated
 * as reconciled without independent position-quantity evidence.
 */
export function createOkxDemoOrderReconciler({
  mode, accountClient, getRiskState, ledger, clock=()=>Date.now(),
  maxSnapshotAgeMs=5000
}={}) {
  if(mode!=="demo") fail("DEMO_MODE_REQUIRED");
  if(!accountClient || !["getOrderByClientId","getAlgoOrderByClientId","getPositionsHistory"].every(k=>typeof accountClient[k]==="function") ||
      typeof getRiskState!=="function" || !ledger ||
      !["getIntent","recordReconciliation","freezeScope","deferReconciliation"].every(k=>typeof ledger[k]==="function") ||
      typeof clock!=="function" || !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs<1) {
    fail("INVALID_DEMO_ORDER_RECONCILER");
  }

  async function reconcileIntent(intentId) {
    if(typeof intentId!=="string"||!intentId.trim()) fail("INVALID_INTENT_ID");
    const intent=await ledger.getIntent(intentId);
    if(!intent || !intent.proposal) fail("INTENT_NOT_FOUND");
    const proposal=intent.proposal;
    if(proposal.mode!=="demo"||proposal.product!=="SWAP"||!ALLOWED.has(proposal.instrumentId)||
        typeof proposal.clientOrderId!=="string"||typeof proposal.algoClientOrderId!=="string"||
        !DECIMAL.test(proposal.contractValue)||!DECIMAL.test(proposal.sz)||!DECIMAL.test(proposal.px)) {
      fail("INVALID_STORED_DEMO_PROPOSAL");
    }
    try {
      const orderResult=await accountClient.getOrderByClientId(proposal.instrumentId,proposal.clientOrderId);
      if(!trusted(orderResult,"OKX_DEMO_PRIVATE_REST")) fail("UNTRUSTED_ORDER_LOOKUP");
      if(orderResult.data.length===0) {
        await ledger.deferReconciliation({intentId,reason:"ORDER_LOOKUP_NOT_FOUND",now:clock(),retryAfterMs:15000});
        return Object.freeze({status:"ORDER_NOT_FOUND_UNRESOLVED",intentId});
      }
      if(orderResult.data.length!==1) fail("AMBIGUOUS_ORDER_LOOKUP");
      const order=orderResult.data[0];
      const orderCreatedAt=Number(order.cTime),orderUpdatedAt=Number(order.uTime);
      if(!Number.isSafeInteger(orderCreatedAt)||!Number.isSafeInteger(orderUpdatedAt)||
          orderCreatedAt<=0||orderUpdatedAt<orderCreatedAt||orderUpdatedAt>clock()) fail("ORDER_TIMESTAMPS_INVALID");
      if(order.instId!==proposal.instrumentId||order.clOrdId!==proposal.clientOrderId||
          order.side!==(proposal.direction==="long"?"buy":"sell")||order.tdMode!=="isolated"||order.ordType!=="limit"||
          compareDecimal(order.sz,proposal.sz)!==0||compareDecimal(order.px,proposal.px)!==0||
          (order.attachAlgoClOrdId && order.attachAlgoClOrdId!==proposal.algoClientOrderId)) {
        fail("EXCHANGE_ORDER_DOES_NOT_MATCH_APPROVED_INTENT");
      }
      const state=mapOrderState(order.state);
      const filled=parseDecimal(order.accFillSz,"EXCHANGE_FILL_SIZE_INVALID");
      const total=parseDecimal(order.sz,"EXCHANGE_ORDER_SIZE_INVALID");
      if(filled.units* (10n**BigInt(total.scale)) > total.units*(10n**BigInt(filled.scale))) {
        fail("FILLED_SIZE_EXCEEDS_ORDER_SIZE");
      }
      const filledSize=order.accFillSz;
      const hasFills=compareDecimal(filledSize,"0")>0;
      const orderFillAt=hasFills?Number(order.fillTime):orderUpdatedAt;
      if(!Number.isSafeInteger(orderFillAt)||orderFillAt<orderCreatedAt||orderFillAt>orderUpdatedAt) {
        fail("ORDER_FILL_TIMESTAMP_INVALID");
      }
      let averagePrice="0";
      if(hasFills) {
        if(typeof order.avgPx!=="string"||compareDecimal(order.avgPx,"0")<=0) fail("EXCHANGE_AVERAGE_FILL_PRICE_INVALID");
        averagePrice=order.avgPx;
      }
      const cumulativeFilledNotionalUsdt=hasFills
        ? moneyProduct([filledSize,proposal.contractValue,averagePrice]) : 0;
      const terminal=["FILLED","CANCELED","REJECTED"].includes(state);
      const remainingContracts=terminal ? "0" : subtractDecimal(order.sz,filledSize);
      const remainingOrderNotionalUsdt=terminal ? 0 :
        moneyProduct([remainingContracts,proposal.contractValue,proposal.px]);

      const algoResult=state==="FILLED"
        ? await accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId)
        : null;
      if(algoResult && (!trusted(algoResult,"OKX_DEMO_PRIVATE_REST")||algoResult.data.length>1)) fail("UNTRUSTED_ALGO_LOOKUP");
      const riskState=await getRiskState();
      const now=clock();
      if(!riskState||riskState.mode!=="demo"||riskState.readOnly!==true||
          riskState.source!=="OKX_DEMO_RECONCILIATION"||
          !Number.isSafeInteger(riskState.accountSnapshotTimestamp)||
          riskState.accountSnapshotTimestamp>now||
          now-riskState.accountSnapshotTimestamp>maxSnapshotAgeMs||
          !Array.isArray(riskState.openPositions)||!Array.isArray(riskState.positionRisk)) {
        fail("FRESH_RECONCILED_POSITION_STATE_REQUIRED");
      }
      const matchingRisk=riskState.positionRisk.filter(p=>p.instrumentId===proposal.instrumentId);
      const matchingPositions=riskState.openPositions.filter(p=>p.instrumentId===proposal.instrumentId);
      if(matchingRisk.length>1||matchingPositions.length>1) fail("AMBIGUOUS_INSTRUMENT_POSITION");
      const positionRisk=matchingRisk[0]||null;
      const positionNotionalUsdt=matchingPositions.length ? numericMoney(matchingPositions[0].notionalUsdt) : 0;
      if(positionRisk && positionRisk.side!==proposal.direction) fail("POSITION_SIDE_DOES_NOT_MATCH_ORDER");
      const positionContracts=positionRisk ? String(positionRisk.contracts) : "0";
      const snapshotIncludesRelevantUpdate=riskState.accountSnapshotTimestamp>=orderFillAt;
      let positionReconciled=snapshotIncludesRelevantUpdate && (hasFills
        ? !!positionRisk && compareDecimal(positionContracts,filledSize)===0
        : !positionRisk && positionNotionalUsdt===0);
      if(hasFills && !positionRisk && positionNotionalUsdt===0 && terminal) {
        const historyResult=await accountClient.getPositionsHistory(proposal.instrumentId);
        if(!trusted(historyResult,"OKX_DEMO_PRIVATE_REST")) fail("UNTRUSTED_POSITION_HISTORY");
        const closedMatches=historyResult.data.filter(row=>{
          return row.instId===proposal.instrumentId&&row.instType==="SWAP"&&row.mgnMode==="isolated"&&
            row.direction===proposal.direction&&typeof row.closeTotalPos==="string"&&
            compareDecimal(row.closeTotalPos,filledSize)===0&&
            Number(row.cTime)>=orderCreatedAt&&Number(row.uTime)>=orderFillAt;
        });
        if(closedMatches.length>1) fail("AMBIGUOUS_CLOSED_POSITION_HISTORY");
        positionReconciled=snapshotIncludesRelevantUpdate && closedMatches.length===1;
      }
      const reconciledFilledNotionalUsdt=positionReconciled ? cumulativeFilledNotionalUsdt : 0;
      const algo=algoResult?.data[0]||null;
      const protectionVerified=hasFills && positionReconciled &&
        protectionMatches(algo,proposal,positionContracts);
      // Position history may be fetched after the initial freshness check. Do not
      // let that await silently age the account snapshot past the ledger limit.
      const observedAt=clock();
      if(!Number.isSafeInteger(observedAt)||observedAt<=0||
          riskState.accountSnapshotTimestamp>observedAt||
          observedAt-riskState.accountSnapshotTimestamp>maxSnapshotAgeMs) {
        fail("FRESH_RECONCILED_POSITION_STATE_REQUIRED");
      }
      const observation={
        verified:true,state,clOrdId:proposal.clientOrderId,observedAt,exchangeOrderFillAt:orderFillAt,exchangeOrderUpdatedAt:orderUpdatedAt,accountSnapshotAt:riskState.accountSnapshotTimestamp,
        filledSize,cumulativeFilledNotionalUsdt,remainingOrderNotionalUsdt,positionNotionalUsdt,
        reconciledFilledNotionalUsdt,positionReconciled,protectionVerified,parentTerminal:terminal
      };
      const recorded=await ledger.recordReconciliation({intentId,observation,now:observedAt});
      return Object.freeze({status:"RECONCILED",intentId,...recorded});
    } catch (error) {
      await ledger.freezeScope({intentId,reason:"RECONCILIATION_FAILED",now:clock()});
      const code = typeof error?.message === "string" && /^[A-Z0-9_]{1,64}$/.test(error.message)
        ? error.message : "RECONCILIATION_FAILED";
      return Object.freeze({status:"ATTENTION_REQUIRED",intentId,scopeFrozen:true,reason:code});
    }
  }
  return Object.freeze({mode:"demo",readOnly:true,reconcileIntent});
}
