const API_BASE = "https://openapi.okx.com";
const ALLOWED = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const ID = /^[A-Za-z0-9]{1,32}$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const MAX_BYTES = 128 * 1024;
function fail(code) { throw new Error(code); }
const text = value => typeof value === "string" && value.trim().length > 0;
const decimal = value => typeof value === "string" && DECIMAL.test(value);
const positiveDecimal = value => decimal(value) && /[1-9]/.test(value);

async function readJson(response,{allowMissingOrder=false}={}) {
  if (!response || response.status !== 200 || response.ok !== true) fail("OKX_DEMO_RECONCILIATION_HTTP_ERROR");
  const type=response.headers?.get?.("content-type")??"";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(type)) fail("OKX_DEMO_RECONCILIATION_CONTENT_TYPE_INVALID");
  const length=response.headers?.get?.("content-length");
  if(length!==null&&length!==undefined){const n=Number(length);if(!Number.isSafeInteger(n)||n<0||n>MAX_BYTES)fail("OKX_DEMO_RECONCILIATION_TOO_LARGE");}
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes.byteLength>MAX_BYTES)fail("OKX_DEMO_RECONCILIATION_TOO_LARGE");
  let body;try{body=JSON.parse(new TextDecoder().decode(bytes));}catch{fail("OKX_DEMO_RECONCILIATION_JSON_INVALID");}
  if(body?.code==="51603"&&allowMissingOrder) return [];
  if(!body||body.code!=="0"||!Array.isArray(body.data))fail("OKX_DEMO_RECONCILIATION_API_ERROR");
  return body.data;
}
function compareDecimal(a,b){
  if(!decimal(a)||!decimal(b))return false;
  const [aw,af=""]=a.split("."),[bw,bf=""]=b.split(".");
  const scale=Math.max(af.length,bf.length);
  return BigInt(aw)*10n**BigInt(scale)+BigInt(af.padEnd(scale,"0")||"0")===
    BigInt(bw)*10n**BigInt(scale)+BigInt(bf.padEnd(scale,"0")||"0");
}

/** Read-only OKX Demo order and attached-algo reconciliation. No write methods. */
export function createOkxDemoOrderReconciliationClient({
  mode,readOnly,signer,fetchImpl=globalThis.fetch,timeoutMs=5000
}={}){
  if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
  if(readOnly!==true)fail("READ_ONLY_MODE_REQUIRED");
  if(!signer||signer.mode!=="demo"||signer.readOnly!==true||typeof signer.signGet!=="function"||
     typeof fetchImpl!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000)fail("INVALID_DEMO_RECONCILIATION_CLIENT");

  async function get(path,{allowMissingOrder=false}={}){
    const headers=await signer.signGet(path);
    if(headers?.["x-simulated-trading"]!=="1")fail("DEMO_RECONCILIATION_HEADER_REQUIRED");
    const controller=new AbortController();let timer;
    try{
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error("OKX_DEMO_RECONCILIATION_TIMEOUT"));},timeoutMs);});
      const operation=(async()=>{
        const response=await fetchImpl(API_BASE+path,{method:"GET",headers,redirect:"error",signal:controller.signal});
        return await readJson(response,{allowMissingOrder});
      })();
      return await Promise.race([operation,timeout]);
    }finally{clearTimeout(timer);}
  }

  async function getOrder({instId,clOrdId}={}){
    if(!ALLOWED.has(instId)||typeof clOrdId!=="string"||!ID.test(clOrdId))fail("ORDER_LOOKUP_PARAMETERS_INVALID");
    const path="/api/v5/trade/order?instId="+instId+"&clOrdId="+clOrdId;
    const data=await get(path,{allowMissingOrder:true});
    if(data.length===0)return Object.freeze({found:false,verified:true,source:"OKX_DEMO_READ_ONLY"});
    if(data.length!==1)fail("ORDER_LOOKUP_AMBIGUOUS");
    const row=data[0];
    if(!row||row.instType!=="SWAP"||row.instId!==instId||row.clOrdId!==clOrdId||
       !["live","partially_filled","filled","canceled","mmp_canceled"].includes(row.state)||
       row.tdMode!=="isolated"||!["buy","sell"].includes(row.side)||
       !positiveDecimal(row.sz)||!decimal(row.accFillSz)||!Array.isArray(row.attachAlgoOrds)||
       !text(row.ordId)||!/^\d+$/.test(row.cTime||"")||!/^\d+$/.test(row.uTime||"")||
       Number(row.uTime)<Number(row.cTime))fail("ORDER_LOOKUP_RESPONSE_INVALID");
    const hasFill=positiveDecimal(row.accFillSz);
    if(hasFill&&(!positiveDecimal(row.avgPx)||!/^\d+$/.test(row.fillTime||"")||
       Number(row.fillTime)<Number(row.cTime)||Number(row.fillTime)>Number(row.uTime)))fail("ORDER_FILL_TIMESTAMP_INVALID");
    return Object.freeze({found:true,verified:true,source:"OKX_DEMO_READ_ONLY",order:Object.freeze({
      instId:row.instId,clOrdId:row.clOrdId,ordId:row.ordId,state:row.state,side:row.side,
      posSide:row.posSide,tdMode:row.tdMode,sz:row.sz,accFillSz:row.accFillSz,avgPx:row.avgPx,
      attachAlgoOrds:Object.freeze(row.attachAlgoOrds),cTime:row.cTime,fillTime:row.fillTime??"",uTime:row.uTime
    })});
  }

  async function getAttachedAlgoOrder({algoClOrdId}={}){
    if(typeof algoClOrdId!=="string"||!ID.test(algoClOrdId))fail("ALGO_LOOKUP_PARAMETERS_INVALID");
    const data=await get("/api/v5/trade/order-algo?algoClOrdId="+algoClOrdId);
    if(data.length===0)return Object.freeze({found:false,verified:true,source:"OKX_DEMO_READ_ONLY"});
    if(data.length!==1)fail("ALGO_LOOKUP_AMBIGUOUS");
    const row=data[0];
    if(!row||row.instType!=="SWAP"||!ALLOWED.has(row.instId)||row.algoClOrdId!==algoClOrdId||
       !["live","effective"].includes(row.state)||row.tdMode!=="isolated"||
       !["buy","sell"].includes(row.side)||!positiveDecimal(row.sz)||
       !positiveDecimal(row.tpTriggerPx)||!positiveDecimal(row.slTriggerPx)||
       row.tpTriggerPxType!=="mark"||row.slTriggerPxType!=="mark"||
       row.tpOrdPx!=="-1"||row.slOrdPx!=="-1"||!/^\d+$/.test(row.uTime||""))fail("ALGO_PROTECTION_RESPONSE_INVALID");
    return Object.freeze({found:true,verified:true,source:"OKX_DEMO_READ_ONLY",algo:Object.freeze({
      instId:row.instId,algoClOrdId:row.algoClOrdId,algoId:row.algoId,state:row.state,
      side:row.side,posSide:row.posSide,tdMode:row.tdMode,sz:row.sz,
      tpTriggerPx:row.tpTriggerPx,tpTriggerPxType:row.tpTriggerPxType,tpOrdPx:row.tpOrdPx,
      slTriggerPx:row.slTriggerPx,slTriggerPxType:row.slTriggerPxType,slOrdPx:row.slOrdPx,uTime:row.uTime
    })});
  }

  async function reconcileProtection({proposal,order}={}){
    if(!proposal||!order?.found||order.verified!==true)fail("VERIFIED_PARENT_ORDER_REQUIRED");
    if(order.order.instId!==proposal.instrumentId||order.order.clOrdId!==proposal.clientOrderId)fail("PARENT_ORDER_IDENTITY_MISMATCH");
    const filled=positiveDecimal(order.order.accFillSz);
    if(!filled)return Object.freeze({verified:true,parentState:order.order.state,parentTerminal:["filled","canceled","mmp_canceled"].includes(order.order.state),filled:false,protectionStatus:"NOT_REQUIRED_NO_FILL",protectionVerified:false});
    if(["canceled","mmp_canceled"].includes(order.order.state))return Object.freeze({verified:true,parentState:order.order.state,parentTerminal:true,filled:true,protectionStatus:"CANCELED_PARTIAL_UNPROTECTED",protectionVerified:false});
    if(order.order.state!=="filled")return Object.freeze({verified:true,parentState:order.order.state,parentTerminal:false,filled:true,protectionStatus:"PENDING_PARENT_FULL_FILL",protectionVerified:false});
    const algo=await getAttachedAlgoOrder({algoClOrdId:proposal.algoClientOrderId});
    if(!algo.found)return Object.freeze({verified:true,parentState:order.order.state,filled:true,protectionStatus:"MISSING",protectionVerified:false});
    const a=algo.algo;
    const closingSide=order.order.side==="buy"?"sell":"buy";
     const matches=a.state==="live"&&a.instId===proposal.instrumentId&&a.side===closingSide&&
      a.tdMode==="isolated"&&a.posSide===(proposal.posSide??"net")&&order.order.posSide===(proposal.posSide??"net")&&
      compareDecimal(a.sz,order.order.accFillSz)&&
      compareDecimal(a.tpTriggerPx,proposal.tpTriggerPx)&&compareDecimal(a.slTriggerPx,proposal.slTriggerPx)&&
      a.tpTriggerPxType==="mark"&&a.slTriggerPxType==="mark";
    return Object.freeze({
      verified:true,parentState:order.order.state,parentTerminal:true,filled:true,
      protectionStatus:matches?"VERIFIED":"MISMATCH",
      protectionVerified:matches,algoOrder:a
    });
  }

  return Object.freeze({mode:"demo",readOnly:true,getOrder,getAttachedAlgoOrder,reconcileProtection});
}
