#!/usr/bin/env python3
"""Isolated OKX Demo API client. All requests are hard-routed to Demo Trading."""
from __future__ import annotations
import argparse, base64, hashlib, hmac, json, os, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

BASE_URL = "https://openapi.okx.com"
MAX_ORDER_QUOTE_USDT = Decimal("25")

class DemoAPIError(RuntimeError):
    pass

def _timestamp() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

def _is_allowed_instrument_id(inst_id: str) -> bool:
    if not isinstance(inst_id, str) or not inst_id.endswith("-USDT"):
        return False
    base = inst_id[:-5].upper()
    excluded = {"USDC","USDE","USDP","DAI","FDUSD","TUSD","PYUSD","USDG","USDD","USDS","USD1","BUSD","USTC","EURT","EURS","USDK"}
    return bool(base) and "-" not in base and base not in excluded and not base.endswith(("3L","3S","5L","5S"))

class OKXDemoClient:
    """Authenticated client that cannot switch to the live trading environment."""
    def __init__(self, api_key=None, secret_key=None, passphrase=None, opener=None):
        self.api_key = (api_key if api_key is not None else os.getenv("OKX_DEMO_API_KEY","")).strip()
        self.secret_key = (secret_key if secret_key is not None else os.getenv("OKX_DEMO_SECRET_KEY","")).strip()
        self.passphrase = (passphrase if passphrase is not None else os.getenv("OKX_DEMO_PASSPHRASE","")).strip()
        self.opener = opener or urllib.request.urlopen
        if not all((self.api_key,self.secret_key,self.passphrase)):
            raise DemoAPIError("Missing OKX Demo credentials. Configure the three OKX_DEMO_* secrets.")

    def _request(self, method: str, path: str, body=None):
        method = method.upper()
        body_text = json.dumps(body,separators=(",",":"),ensure_ascii=False) if body is not None else ""
        timestamp = _timestamp()
        prehash = f"{timestamp}{method}{path}{body_text}".encode()
        signature = base64.b64encode(hmac.new(self.secret_key.encode(),prehash,hashlib.sha256).digest()).decode()
        headers = {
            "OK-ACCESS-KEY":self.api_key, "OK-ACCESS-SIGN":signature,
            "OK-ACCESS-TIMESTAMP":timestamp, "OK-ACCESS-PASSPHRASE":self.passphrase,
            "x-simulated-trading":"1", "Content-Type":"application/json",
            "Accept":"application/json", "User-Agent":"okx-demo-agent/1.0"
        }
        request = urllib.request.Request(BASE_URL+path,data=body_text.encode() if body is not None else None,headers=headers,method=method)
        try:
            with self.opener(request,timeout=15) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8",errors="replace")
            raise DemoAPIError(f"OKX Demo HTTP {exc.code}: {detail[:500]}") from exc
        except Exception as exc:
            raise DemoAPIError(f"OKX Demo request failed: {exc}") from exc
        if not isinstance(payload,dict) or payload.get("code") != "0":
            code = payload.get("code","UNKNOWN") if isinstance(payload,dict) else "INVALID_RESPONSE"
            msg = payload.get("msg","Malformed response") if isinstance(payload,dict) else "Malformed response"
            raise DemoAPIError(f"OKX Demo API error {code}: {msg}")
        if not isinstance(payload.get("data"),list):
            raise DemoAPIError("OKX Demo returned an unexpected response shape.")
        return payload["data"]

    def get_usdt_balance(self):
        rows = self._request("GET","/api/v5/account/balance?ccy=USDT")
        if not rows or not isinstance(rows[0].get("details"),list):
            raise DemoAPIError("USDT balance details are missing in the Demo response.")
        usdt = next((x for x in rows[0]["details"] if x.get("ccy")=="USDT"),None)
        if usdt is None:
            return {"ccy":"USDT","cashBal":"0","availBal":"0","eq":"0"}
        return {k:str(usdt.get(k,"0")) for k in ("ccy","cashBal","availBal","eq")}

    def get_spot_instrument(self, inst_id):
        if not _is_allowed_instrument_id(inst_id):
            raise DemoAPIError("Only standard USDT-quoted Spot crypto pairs are allowed.")
        query = urllib.parse.urlencode({"instType":"SPOT","instId":inst_id})
        rows = self._request("GET",f"/api/v5/account/instruments?{query}")
        if not rows:
            raise DemoAPIError(f"Instrument {inst_id} is not available for this Demo account.")
        item = rows[0]
        if item.get("instType")!="SPOT" or item.get("quoteCcy")!="USDT" or item.get("state")!="live" or str(item.get("instCategory",""))!="1":
            raise DemoAPIError("Instrument is not an active USDT Spot market.")
        return item

    def place_market_buy(self, inst_id, quote_amount_usdt, client_order_id):
        """Capped Demo-only BUY. This method is not exposed by the CLI/workflow."""
        if os.getenv("OKX_DEMO_ORDER_WRITES_ENABLED","").lower()!="true":
            raise DemoAPIError("Order writes are disabled.")
        if not _is_allowed_instrument_id(inst_id):
            raise DemoAPIError("Only standard USDT-quoted Spot crypto pairs are allowed.")
        try:
            amount = Decimal(str(quote_amount_usdt))
        except (InvalidOperation,TypeError):
            raise DemoAPIError("Order size must be a valid USDT amount.") from None
        if not amount.is_finite() or amount<=0 or amount>MAX_ORDER_QUOTE_USDT:
            raise DemoAPIError("Demo BUY size must be greater than zero and no more than 25 USDT.")
        if not client_order_id or len(client_order_id)>32 or not client_order_id.isascii():
            raise DemoAPIError("client_order_id must be 1–32 ASCII characters for idempotency.")
        self.get_spot_instrument(inst_id)
        body = {"instId":inst_id,"tdMode":"cash","side":"buy","ordType":"market",
                "sz":format(amount,"f"),"tgtCcy":"quote_ccy","slippagePct":"0.005",
                "clOrdId":client_order_id}
        rows = self._request("POST","/api/v5/trade/order",body)
        if not rows or not rows[0].get("ordId"):
            raise DemoAPIError("OKX did not return an order ID; order acceptance is unconfirmed.")
        return rows[0]

def validate_read_only():
    client = OKXDemoClient()
    balance = client.get_usdt_balance()
    print("OKX Demo authenticated read-only check: PASS")
    print("Trading environment: DEMO (x-simulated-trading: 1)")
    print(f"USDT available balance: {balance['availBal']}")
    print(f"USDT cash balance: {balance['cashBal']}")
    print("Order writes: DISABLED for this check; no order was submitted.")
    return 0

def main():
    parser = argparse.ArgumentParser(description="OKX Demo read-only credential and balance validation")
    parser.add_argument("--check",action="store_true",help="validate Demo authentication and USDT balance; never places an order")
    args = parser.parse_args()
    if not args.check:
        parser.error("Only --check is exposed by this command. Order execution requires a separately reviewed workflow.")
    return validate_read_only()

if __name__=="__main__":
    raise SystemExit(main())
