import unittest
from hybrid_public_portfolio_research import collect_public_dataset

def candles(n=70,start=1000):
    return [[str((start+i)*3600000),"100","103","97","100","100","0","0","1"] for i in range(n)]

class PublicCollectorTests(unittest.TestCase):
    def test_collects_and_aligns_spot_swap_and_funding(self):
        def universe(): return [{"instId":"BTC-USDT"}]
        def get(endpoint,params):
            if endpoint.endswith("/instruments"):
                return [{"instId":"BTC-USDT-SWAP","state":"live"}]
            if endpoint.endswith("/funding-rate-history"):
                return [{"fundingTime":str(1066*3600000),"fundingRate":"0.0001"}]
            raise AssertionError(endpoint)
        result=collect_public_dataset(1,universe,lambda inst,limit:candles(),get)
        self.assertEqual(set(result["candles"]),{"BTC-USDT","BTC-USDT-SWAP"})
        self.assertEqual(len(result["candles"]["BTC-USDT"]),70)
        self.assertEqual(len(result["funding_events"]["BTC-USDT-SWAP"]),1)
        self.assertFalse(result["collection"]["credentials_used"])

    def test_rejects_less_than_65_aligned_candles(self):
        def universe(): return [{"instId":"BTC-USDT"}]
        def get(endpoint,params):
            return [{"instId":"BTC-USDT-SWAP","state":"live"}] if endpoint.endswith("/instruments") else []
        with self.assertRaises(RuntimeError):
            collect_public_dataset(1,universe,lambda inst,limit:candles(64),get)

    def test_market_cap_is_bounded(self):
        with self.assertRaises(ValueError):
            collect_public_dataset(21,lambda:[],lambda *_:[],lambda *_:[])

if __name__=="__main__":
    unittest.main()
