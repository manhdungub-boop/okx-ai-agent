import base64, hashlib, hmac, json, os, unittest
from unittest.mock import patch
from demo_execution import DemoAPIError, OKXDemoClient, _is_allowed_instrument_id

class FakeResponse:
    def __init__(self,payload): self.payload=json.dumps(payload).encode()
    def __enter__(self): return self
    def __exit__(self,*args): return False
    def read(self): return self.payload

class DemoClientTests(unittest.TestCase):
    def make_client(self,payload=None,captured=None):
        def opener(request,timeout=15):
            if captured is not None: captured.append(request)
            return FakeResponse(payload or {"code":"0","data":[{"details":[{"ccy":"USDT","availBal":"125.5","cashBal":"130","eq":"130"}]}]})
        return OKXDemoClient("demo-key","demo-secret","demo-pass",opener=opener)
    def test_missing_credentials_fail_closed(self):
        with patch.dict(os.environ,{},clear=True):
            with self.assertRaises(DemoAPIError): OKXDemoClient()
    def test_read_only_balance_request_always_sets_demo_header(self):
        captured=[]; client=self.make_client(captured=captured)
        self.assertEqual(client.get_usdt_balance()["availBal"],"125.5")
        self.assertEqual(captured[0].get_header("X-simulated-trading"),"1")
        self.assertIn("/api/v5/account/balance?ccy=USDT",captured[0].full_url)
    def test_signature_and_demo_header(self):
        captured=[]; client=self.make_client({"code":"0","data":[{"ordId":"123"}]},captured)
        client._request("POST","/api/v5/trade/order",{"instId":"BTC-USDT"})
        req=captured[0]; timestamp=req.get_header("Ok-access-timestamp")
        prehash=f'{timestamp}POST/api/v5/trade/order{{"instId":"BTC-USDT"}}'.encode()
        expected=base64.b64encode(hmac.new(b"demo-secret",prehash,hashlib.sha256).digest()).decode()
        self.assertEqual(req.get_header("Ok-access-sign"),expected)
        self.assertEqual(req.get_header("X-simulated-trading"),"1")
    def test_symbol_allowlist_shape(self):
        self.assertTrue(_is_allowed_instrument_id("BTC-USDT"))
        for symbol in ("BTC-USDC","BTC-USDT-SWAP","USDC-USDT","BTC3L-USDT"):
            self.assertFalse(_is_allowed_instrument_id(symbol),symbol)
    def test_instrument_rejects_non_crypto_category(self):
        payload={"code":"0","data":[{"instType":"SPOT","quoteCcy":"USDT","state":"live","instCategory":"3"}]}
        with self.assertRaisesRegex(DemoAPIError,"active USDT Spot"):
            self.make_client(payload).get_spot_instrument("XNVDA-USDT")
    def test_order_writes_disabled_by_default(self):
        with patch.dict(os.environ,{},clear=True):
            with self.assertRaisesRegex(DemoAPIError,"disabled"):
                self.make_client().place_market_buy("BTC-USDT","10","demo-test-1")
    def test_order_cap_enforced_before_api_call(self):
        with patch.dict(os.environ,{"OKX_DEMO_ORDER_WRITES_ENABLED":"true"}):
            with self.assertRaisesRegex(DemoAPIError,"25 USDT"):
                self.make_client().place_market_buy("BTC-USDT","25.01","demo-test-2")
    def test_client_order_id_length_guard(self):
        with patch.dict(os.environ,{"OKX_DEMO_ORDER_WRITES_ENABLED":"true"}):
            with self.assertRaisesRegex(DemoAPIError,"client_order_id"):
                self.make_client().place_market_buy("BTC-USDT","10","x"*33)
    def test_api_error_response_fails(self):
        with self.assertRaisesRegex(DemoAPIError,"50101"):
            self.make_client({"code":"50101","msg":"Invalid API key","data":[]}).get_usdt_balance()

if __name__=="__main__": unittest.main()
