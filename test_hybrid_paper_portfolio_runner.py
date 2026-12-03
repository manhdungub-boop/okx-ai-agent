import unittest
from types import SimpleNamespace
from hybrid_paper_portfolio_runner import build_hybrid_signals, _to_rows

def candles(n=70, start=1000):
    return [[(start+i)*3600000,"100","103","97","100","100"] for i in range(n)]

class HybridPortfolioRunnerTests(unittest.TestCase):
    def test_spot_long_maps_to_spot_position(self):
        def router(inst, history):
            return SimpleNamespace(action="SPOT_LONG_PAPER",strategy="TREND")
        raw={"BTC-USDT":candles()}
        signals,counts=build_hybrid_signals(raw,{},router,lambda _:1.5)
        self.assertEqual(signals["BTC-USDT"][64]["side"],"LONG")
        self.assertEqual(signals["BTC-USDT"][64]["stop_distance"],3.0)
        self.assertEqual(counts["spot_long"],5)

    def test_short_requires_swap_confirmation_and_funding(self):
        def router(inst, history):
            return SimpleNamespace(action="FUTURES_SHORT_PAPER",strategy="SHORT_TREND")
        spot,swap=candles(),candles()
        raw={"BTC-USDT":spot,"BTC-USDT-SWAP":swap}
        no_funding,counts=build_hybrid_signals(raw,{},router,lambda _:2.0)
        self.assertNotIn("BTC-USDT-SWAP",no_funding)
        self.assertEqual(counts["blocked_short_no_funding"],5)
        with_funding,counts=build_hybrid_signals(raw,{"BTC-USDT-SWAP":[{"timestamp":spot[0][0],"rate":0.0001}]},router,lambda _:2.0)
        self.assertEqual(with_funding["BTC-USDT-SWAP"][64]["side"],"SHORT")
        self.assertEqual(counts["futures_short"],5)

    def test_short_blocks_when_swap_disagrees(self):
        def router(inst, history):
            action="FUTURES_SHORT_PAPER" if inst.endswith("-USDT") else "NO_TRADE"
            return SimpleNamespace(action=action,strategy="X")
        raw={"BTC-USDT":candles(),"BTC-USDT-SWAP":candles()}
        signals,counts=build_hybrid_signals(raw,{"BTC-USDT-SWAP":[{"timestamp":1,"rate":0.01}]},router,lambda _:1.0)
        self.assertEqual(signals,{})
        self.assertEqual(counts["blocked_short_disagreement"],5)

    def test_rejects_misaligned_histories(self):
        raw={"BTC-USDT":candles(),"BTC-USDT-SWAP":candles(start=1001)}
        with self.assertRaises(ValueError):
            build_hybrid_signals(raw,{},lambda *_:None,lambda _:1.0)

if __name__=="__main__":
    unittest.main()
