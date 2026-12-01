import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxDemoOrderSigner } from "../src/okx-demo-order-signer.js";

const order = {
  instId: "BTC-USDT-SWAP",
  tdMode: "isolated",
  clOrdId: "demoOrder0001",
  side: "buy",
  ordType: "limit",
  px: "50000.0",
  sz: "1",
  attachAlgoOrds: [{
    attachAlgoClOrdId: "demoProtect0001",
    tpTriggerPx: "52000.0",
    tpTriggerPxType: "mark",
    tpOrdPx: "-1",
    slTriggerPx: "49000.0",
    slTriggerPxType: "mark",
    slOrdPx: "-1"
  }]
};
const body = JSON.stringify(order);
const instrument = {
  instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",
  ctVal:"0.0001",ctValCcy:"BTC",settleCcy:"USDT",
  lotSz:"1",minSz:"1",tickSz:"0.1"
};
const validationFor = (value, instrumentMetadata=instrument, maxNotionalUsdt=25) => ({
  proposal:{
    instrumentId:value.instId,direction:value.side==="buy"?"long":"short",
    contracts:value.sz,entryPrice:value.px,markPrice:"50000.0",
    stopLossPrice:value.attachAlgoOrds?.[0]?.slTriggerPx,
    takeProfitPrice:value.attachAlgoOrds?.[0]?.tpTriggerPx,
    clientOrderId:value.clOrdId,
    attachAlgoClientOrderId:value.attachAlgoOrds?.[0]?.attachAlgoClOrdId,
    marginMode:value.tdMode,orderType:value.ordType
  },
  instrument:instrumentMetadata,positionMode:"net_mode",maxNotionalUsdt
});
const config = {
  mode: "demo",
  writeEnabled: true,
  apiKey: "demo-api-key",
  secretKey: "demo-secret-key",
  passphrase: "demo-passphrase",
  cryptoProvider: webcrypto,
  clock: () => Date.parse("2026-12-01T00:00:00.000Z")
};
const signer = () => createOkxDemoOrderSigner(config);
const sign = (value, instrumentMetadata=instrument, maxNotionalUsdt=25) => signer().signOrder({
  method:"POST",path:"/api/v5/trade/order",body:JSON.stringify(value),
  ...validationFor(value,instrumentMetadata,maxNotionalUsdt)
});

test("signs exact canonical order bytes for the fixed Demo endpoint and header", async () => {
  const result = await signer().signOrder({
    method:"POST",path:"/api/v5/trade/order",body,...validationFor(order)
  });
  const timestamp = "2026-12-01T00:00:00.000Z";
  const expected = createHmac("sha256", config.secretKey)
    .update(timestamp + "POST/api/v5/trade/order" + body)
    .digest("base64");
  assert.equal(result.headers["OK-ACCESS-SIGN"], expected);
  assert.equal(result.headers["OK-ACCESS-TIMESTAMP"], timestamp);
  assert.equal(result.headers["x-simulated-trading"], "1");
  assert.equal(result.headers["OK-ACCESS-KEY"], config.apiKey);
  assert.equal(result.body, body);
  assert.equal(result.mode, "demo");
  assert.equal(result.writeEnabled, true);
  assert.equal(Object.isFrozen(result.headers), true);
});

test("fails closed when not explicitly configured for Demo writes", () => {
  assert.throws(() => createOkxDemoOrderSigner({ ...config, mode: "live" }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoOrderSigner({ ...config, writeEnabled: false }), /DEMO_ORDER_WRITES_DISABLED/);
  assert.throws(() => createOkxDemoOrderSigner({ ...config, apiKey: "" }), /OKX_DEMO_CREDENTIALS_REQUIRED/);
});

test("rejects arbitrary paths, methods and non-canonical body bytes", async () => {
  const instance = signer();
  await assert.rejects(instance.signOrder({ method: "GET", path: "/api/v5/account/balance", body }), /WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(instance.signOrder({ method: "POST", path: "/api/v5/trade/cancel-order", body }), /WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(instance.signOrder({ method: "POST", path: "/api/v5/trade/order", body: JSON.stringify(order, null, 2) }), /BODY_NOT_CANONICAL/);
});

test("rejects unprotected, market, cross-margin, unknown-instrument and extra-field orders", async () => {
  const invalid = [
    { ...order, attachAlgoOrds: [] },
    { ...order, ordType: "market" },
    { ...order, tdMode: "cross" },
    { ...order, instId: "DOGE-USDT-SWAP" },
    { ...order, withdrawal: true }
  ];
  for (const value of invalid) await assert.rejects(sign(value));
});

test("rejects zero sizes while preserving tiny positive decimal strings", async () => {
  for (const sz of ["0", "0.0", "0.000"]) {
    await assert.rejects(sign({ ...order, sz }), /BODY_NOT_ALLOWED/);
  }
  await assert.doesNotReject(sign({ ...order, sz:"0.00000001" },{...instrument,lotSz:"0.00000001",minSz:"0.00000001"}));
});

test("rejects non-string identifiers and decimal fields before regex validation", async () => {
  const invalid = [
    { ...order, clOrdId: 123 },
    { ...order, px: 50000 },
    { ...order, sz: 1 },
    { ...order, attachAlgoOrds: [{ ...order.attachAlgoOrds[0], attachAlgoClOrdId: 123 }] },
    { ...order, attachAlgoOrds: [{ ...order.attachAlgoOrds[0], tpTriggerPx: 52000 }] },
    { ...order, attachAlgoOrds: [{ ...order.attachAlgoOrds[0], slTriggerPx: 49000 }] }
  ];
  for (const value of invalid) await assert.rejects(sign(value));
});

test("rejects malformed attached protection and duplicate client identifiers", async () => {
  const badProtection = {
    ...order,
    attachAlgoOrds: [{ ...order.attachAlgoOrds[0], slOrdPx: "0" }]
  };
  const duplicateId = {
    ...order,
    attachAlgoOrds: [{ ...order.attachAlgoOrds[0], attachAlgoClOrdId: order.clOrdId }]
  };
  for (const value of [badProtection, duplicateId]) await assert.rejects(sign(value));
});
