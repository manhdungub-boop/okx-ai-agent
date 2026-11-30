import { createHmac } from "node:crypto";
const API_BASE="https://openapi.okx.com", DEMO_HEADER="1", ALLOWED=["BTC-USDT-SWAP","ETH-USDT-SWAP"], MAX_BYTES=256*1024;
function fail(code){throw new Error(code);}
function timestamp(clock){const d=new Date(clock());if(!Number.isFinite(d.getTime()))fail("INVALID_CLOCK");return d.toISOString();}
function sign(secret,t,path){return createHmac("sha256",secret).update(t+"GET"+path).digest("base64");}
async function requestJson(ctx,path,{method="GET",body}={}){
 const t=timestamp(ctx.clock), controller=new AbortController(); let timer;
 const bodyText=body===undefined?"":JSON.stringify(body);
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error("OKX_DEMO_REQUEST_TIMEOUT"));},ctx.timeoutMs);});
  const headers={accept:"application/json","OK-ACCESS-KEY":ctx.apiKey,"OK-ACCESS-SIGN":createHmac("sha256",ctx.secretKey).update(t+method+path+bodyText).digest("base64"),"OK-ACCESS-TIMESTAMP":t,"OK-ACCESS-PASSPHRASE":ctx.passphrase,"x-simulated-trading":DEMO_HEADER};
  if(body!==undefined)headers["content-type"]="application/json";
  const response=await Promise.race([ctx.fetchImpl(API_BASE+path,{method,headers,...(body===undefined?{}:{body:bodyText}),redirect:"error",signal:controller.signal}),timeout]);
  if(!response||response.status!==200||response.ok!==true)fail("OKX_DEMO_HTTP_ERROR");
  const len=response.headers?.get?.("content-length");if(len!=null){const n=Number(len);if(!Number.isSafeInteger(n)||n<0||n>MAX_BYTES)fail("OKX_DEMO_RESPONSE_TOO_LARGE");}
  if(!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(response.headers?.get?.("content-type")??""))fail("OKX_DEMO_CONTENT_TYPE_INVALID");
  const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>MAX_BYTES)fail("OKX_DEMO_RESPONSE_TOO_LARGE");
  let payload;try{payload=JSON.parse(bytes.toString("utf8"));}catch{fail("OKX_DEMO_JSON_INVALID");}
  if(!payload||payload.code!=="0"||!Array.isArray(payload.data))fail("OKX_DEMO_API_ERROR");return payload.data;
 }finally{clearTimeout(timer);}
}
export function createOkxDemoReadOnlyAccountClient({mode,apiKey,secretKey,passphrase,fetchImpl=globalThis.fetch,clock=()=>new Date(),timeoutMs=5000}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(typeof apiKey!=="string"||!apiKey.trim()||typeof secretKey!=="string"||!secretKey.trim()||typeof passphrase!=="string"||!passphrase.trim())fail("OKX_DEMO_CREDENTIALS_REQUIRED");
 if(typeof fetchImpl!=="function"||typeof clock!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000)fail("INVALID_OKX_DEMO_CLIENT_CONFIGURATION");
 const ctx={fetchImpl,clock,timeoutMs,apiKey,secretKey,passphrase};
 const tagged=data=>Object.freeze({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data});
 async function getBalance(){const data=await requestJson(ctx,"/api/v5/account/balance");if(data.length!==1||!data[0]||!Array.isArray(data[0].details))fail("OKX_DEMO_BALANCE_INVALID");return tagged(data);}
 async function getPositions(){const q=new URLSearchParams({instType:"SWAP",instId:ALLOWED.join(",")});const data=await requestJson(ctx,"/api/v5/account/positions?"+q);if(data.some(r=>!r||!ALLOWED.includes(r.instId)))fail("OKX_DEMO_POSITIONS_INVALID");return tagged(data);}
 async function getAccountPositionRisk(){const data=await requestJson(ctx,"/api/v5/account/account-position-risk?instType=SWAP");if(data.length!==1||!data[0]||!Array.isArray(data[0].balData)||!Array.isArray(data[0].posData)||typeof data[0].ts!=="string"||!/^\d+$/.test(data[0].ts))fail("OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID");return tagged(data);}
 async function getAccountConfig(){const data=await requestJson(ctx,"/api/v5/account/config");if(data.length!==1||!data[0])fail("OKX_DEMO_ACCOUNT_CONFIG_INVALID");return tagged(data);}
 async function getPositionsHistory({instId,after,before,limit=100}={}){
  if(!ALLOWED.includes(instId))fail("INSTRUMENT_NOT_ALLOWED");
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
  for(const cursor of [after,before])if(cursor!==undefined&&(typeof cursor!=="string"||!/^\d{1,16}$/.test(cursor)))fail("INVALID_HISTORY_CURSOR");
  if(after!==undefined&&before!==undefined&&Number(after)>=Number(before))fail("INVALID_HISTORY_RANGE");
  const params=new URLSearchParams({instType:"SWAP",instId,limit:String(limit)});
  if(after!==undefined)params.set("after",after);
  if(before!==undefined)params.set("before",before);
  const data=await requestJson(ctx,"/api/v5/account/positions-history?"+params);
  for(const row of data){
   if(!row||row.instType!=="SWAP"||row.instId!==instId||typeof row.posId!=="string"||!row.posId||
      typeof row.uTime!=="string"||!/^\d+$/.test(row.uTime)||
      typeof row.realizedPnl!=="string"||!row.realizedPnl.trim()||!Number.isFinite(Number(row.realizedPnl))||
      !["1","2","3","4","5","6"].includes(row.type))fail("OKX_DEMO_POSITION_HISTORY_INVALID");
  }
  return tagged(data);
 }
 async function getFillsHistory({instId,after,before,begin,end,limit=100}={}){
  if(!ALLOWED.includes(instId))fail("INSTRUMENT_NOT_ALLOWED");
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
  for(const cursor of [after,before])if(cursor!==undefined&&(typeof cursor!=="string"||!/^\d{1,24}$/.test(cursor)))fail("INVALID_HISTORY_CURSOR");
  if(after!==undefined&&before!==undefined&&BigInt(after)>=BigInt(before))fail("INVALID_HISTORY_RANGE");
  for(const time of [begin,end])if(time!==undefined&&(typeof time!=="string"||!/^\d{13}$/.test(time)))fail("INVALID_HISTORY_TIME");
  if(begin!==undefined&&end!==undefined&&Number(begin)>Number(end))fail("INVALID_HISTORY_RANGE");
  const params=new URLSearchParams({instType:"SWAP",instId,limit:String(limit)});
  if(after!==undefined)params.set("after",after);
  if(before!==undefined)params.set("before",before);
  if(begin!==undefined)params.set("begin",begin);
  if(end!==undefined)params.set("end",end);
  const data=await requestJson(ctx,"/api/v5/trade/fills-history?"+params);
  for(const row of data){
   if(!row||row.instType!=="SWAP"||row.instId!==instId||
      typeof row.billId!=="string"||!/^\d+$/.test(row.billId)||
      typeof row.tradeId!=="string"||!row.tradeId||
      typeof row.fillTime!=="string"||!/^\d{13}$/.test(row.fillTime)||
      typeof row.fillPnl!=="string"||!row.fillPnl.trim()||!Number.isFinite(Number(row.fillPnl))||
      typeof row.fee!=="string"||!row.fee.trim()||!Number.isFinite(Number(row.fee))||
      row.feeCcy!=="USDT"||typeof row.subType!=="string"||!/^\d+$/.test(row.subType)||
      !["long","short","net"].includes(row.posSide))fail("OKX_DEMO_FILL_HISTORY_INVALID");
  }
  return tagged(data);
 }
 async function getFundingBillsHistory({instId,after,before,begin,end,limit=100}={}){
  if(!ALLOWED.includes(instId))fail("INSTRUMENT_NOT_ALLOWED");
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
  for(const cursor of [after,before])if(cursor!==undefined&&(typeof cursor!=="string"||!/^\d{1,24}$/.test(cursor)))fail("INVALID_HISTORY_CURSOR");
  if(after!==undefined&&before!==undefined&&BigInt(after)>=BigInt(before))fail("INVALID_HISTORY_RANGE");
  for(const time of [begin,end])if(time!==undefined&&(typeof time!=="string"||!/^\d{13}$/.test(time)))fail("INVALID_HISTORY_TIME");
  if(begin!==undefined&&end!==undefined&&Number(begin)>Number(end))fail("INVALID_HISTORY_RANGE");
  const params=new URLSearchParams({instType:"SWAP",instId,ccy:"USDT",mgnMode:"isolated",ctType:"linear",type:"8",limit:String(limit)});
  if(after!==undefined)params.set("after",after);
  if(before!==undefined)params.set("before",before);
  if(begin!==undefined)params.set("begin",begin);
  if(end!==undefined)params.set("end",end);
  const raw=await requestJson(ctx,"/api/v5/account/bills-archive?"+params);
  const data=raw;
  for(const row of data){
   if(!row||row.instType!=="SWAP"||row.instId!==instId||typeof row.billId!=="string"||!/^[0-9]+$/.test(row.billId)||row.type!=="8")fail("OKX_DEMO_FUNDING_BILL_INVALID");
   if(!["173","174"].includes(row.subType))continue;
   if(row.ccy!=="USDT"||
      row.mgnMode!=="isolated"||
      typeof row.billId!=="string"||!/^\d+$/.test(row.billId)||
      typeof row.ts!=="string"||!/^\d{13}$/.test(row.ts)||
      typeof row.balChg!=="string"||!row.balChg.trim()||!Number.isFinite(Number(row.balChg))||
      typeof row.pnl!=="string"||!row.pnl.trim()||!Number.isFinite(Number(row.pnl)))fail("OKX_DEMO_FUNDING_BILL_INVALID");
   const delta=Number(row.balChg);
   if((row.subType==="173"&&delta>0)||(row.subType==="174"&&delta<0))fail("OKX_DEMO_FUNDING_SIGN_MISMATCH");
  }
  return tagged(data);
 }
 async function getAccountBillsHistory({after,begin,end,limit=100}={}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
  for(const cursor of [after])if(cursor!==undefined&&(typeof cursor!=="string"||!/^\d{1,24}$/.test(cursor)))fail("INVALID_HISTORY_CURSOR");
  for(const time of [begin,end])if(time!==undefined&&(typeof time!=="string"||!/^\d{13}$/.test(time)))fail("INVALID_HISTORY_TIME");
  if(begin!==undefined&&end!==undefined&&Number(begin)>Number(end))fail("INVALID_HISTORY_RANGE");
  // Deliberately do not filter instType, type, or subtype: transfers and
  // account-level adjustments can have no instrument classification.
  const params=new URLSearchParams({ccy:"USDT",limit:String(limit)});
  if(after!==undefined)params.set("after",after);
  if(begin!==undefined)params.set("begin",begin);
  if(end!==undefined)params.set("end",end);
  const data=await requestJson(ctx,"/api/v5/account/bills-archive?"+params);
  for(const row of data){
   if(!row||row.ccy!=="USDT"||typeof row.billId!=="string"||!/^[0-9]+$/.test(row.billId)||
      typeof row.ts!=="string"||!/^\d{13}$/.test(row.ts)||
      typeof row.type!=="string"||!/^\d+$/.test(row.type)||
      typeof row.subType!=="string"||!/^\d+$/.test(row.subType)||
      typeof row.balChg!=="string"||!row.balChg.trim()||!Number.isFinite(Number(row.balChg))) {
     fail("OKX_DEMO_ACCOUNT_BILL_INVALID");
   }
  }
  return tagged(data);
 }
 async function getAccountBillSubtypes({type}={}){
  if(type!==undefined&&(typeof type!=="string"||!/^\d+(?:,\d+)*$/.test(type)))fail("INVALID_BILL_TYPE_FILTER");
  const params=new URLSearchParams();
  if(type!==undefined)params.set("type",type);
  const data=await requestJson(ctx,"/api/v5/account/subtypes"+(params.size?"?"+params:""));
  for(const row of data){
   if(!row||typeof row.type!=="string"||!/^\d+$/.test(row.type)||
      typeof row.typeDesc!=="string"||!Array.isArray(row.subTypeDetails))fail("OKX_DEMO_BILL_SUBTYPES_INVALID");
   const seen=new Set();
   for(const sub of row.subTypeDetails){
    if(!sub||typeof sub.subType!=="string"||!/^\d+$/.test(sub.subType)||
       typeof sub.subTypeDesc!=="string"||seen.has(sub.subType))fail("OKX_DEMO_BILL_SUBTYPES_INVALID");
    seen.add(sub.subType);
   }
  }
  return tagged(data);
 }
 async function requestAccountBillsHistoryArchive({year,quarter,type}={}){
  if(!Number.isSafeInteger(year)||year<2021||year>9999||!["Q1","Q2","Q3","Q4"].includes(quarter))fail("INVALID_ARCHIVE_QUARTER");
  const month=(Number(quarter.slice(1))-1)*3;
  const start=Math.max(Date.UTC(year,month,1),Date.UTC(2021,1,1));
  const currentQuarterStart=Date.UTC(new Date(ctx.clock()).getUTCFullYear(),Math.floor(new Date(ctx.clock()).getUTCMonth()/3)*3,1);
  if(start>=currentQuarterStart)fail("CURRENT_OR_FUTURE_QUARTER_NOT_AVAILABLE");
  if(type!==undefined&&(typeof type!=="string"||!/^\\d+(?:,\\d+)*$/.test(type)))fail("INVALID_BILL_TYPE_FILTER");
  const body={year:String(year),quarter,...(type===undefined?{}:{type})};
  const data=await requestJson(ctx,"/api/v5/account/bills-history-archive",{method:"POST",body});
  if(data.length!==1||!data[0]||!["true","false"].includes(data[0].result)||typeof data[0].ts!=="string"||!/^\\d{13}$/.test(data[0].ts))fail("OKX_DEMO_ARCHIVE_REQUEST_INVALID");
  return tagged(data);
 }
 async function getAccountBillsHistoryArchive({year,quarter,type}={}){
  if(!Number.isSafeInteger(year)||year<2021||year>9999||!["Q1","Q2","Q3","Q4"].includes(quarter))fail("INVALID_ARCHIVE_QUARTER");
  if(type!==undefined&&(typeof type!=="string"||!/^\\d+(?:,\\d+)*$/.test(type)))fail("INVALID_BILL_TYPE_FILTER");
  const params=new URLSearchParams({year:String(year),quarter});
  if(type!==undefined)params.set("type",type);
  const data=await requestJson(ctx,"/api/v5/account/bills-history-archive?"+params);
  if(data.length!==1||!data[0]||!["finished","ongoing","failed"].includes(data[0].state))fail("OKX_DEMO_ARCHIVE_STATUS_INVALID");
  if(data[0].state==="finished"&&(typeof data[0].fileHref!=="string"||!data[0].fileHref))fail("OKX_DEMO_ARCHIVE_LINK_MISSING");
  return tagged(data);
 }
 async function getLeverageInfo(instId){if(!ALLOWED.includes(instId))fail("INSTRUMENT_NOT_ALLOWED");const q=new URLSearchParams({instId,mgnMode:"isolated"});const data=await requestJson(ctx,"/api/v5/account/leverage-info?"+q);if(!data.length||data.some(r=>!r||r.instId!==instId||r.mgnMode!=="isolated"||!["long","short","net"].includes(r.posSide)))fail("OKX_DEMO_LEVERAGE_INFO_INVALID");return tagged(data);}
 return Object.freeze({getBalance,getPositions,getPositionsHistory,getFillsHistory,getFundingBillsHistory,getAccountBillsHistory,getAccountBillSubtypes,getAccountPositionRisk,getAccountConfig,getLeverageInfo,requestAccountBillsHistoryArchive,getAccountBillsHistoryArchive});
}
