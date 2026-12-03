import unittest
from strategy_router import classify_regime, route_signal

def candle(close, high=None, low=None):
    return ["0",str(close),str(high if high is not None else close*1.002),
            str(low if low is not None else close*0.998),str(close),"0","0","0","1"]

class StrategyRouterTests(unittest.TestCase):
    def test_insufficient_history_fails_closed(self):
        self.assertEqual(classify_regime([candle(100)]*64)[0],"INSUFFICIENT_DATA")
        self.assertEqual(route_signal("BTC-USDT",[candle(100)]*64).action,"NO_TRADE")
    def test_uptrend_detected(self):
        rows=[candle(100+i*0.5) for i in range(100)]
        self.assertEqual(classify_regime(rows)[0],"UPTREND")
        self.assertEqual(route_signal("BTC-USDT",rows).regime,"UPTREND")
    def test_downtrend_detected(self):
        rows=[candle(150-i*0.5) for i in range(100)]
        self.assertEqual(classify_regime(rows)[0],"DOWNTREND")
        decision=route_signal("BTC-USDT",rows)
        self.assertEqual(decision.action,"SELL")
        self.assertEqual(decision.strategy,"risk_off")
    def test_high_volatility_blocks(self):
        rows=[candle(100+(i%2)*10,high=115,low=85) for i in range(100)]
        decision=route_signal("BTC-USDT",rows)
        self.assertEqual(decision.regime,"HIGH_VOLATILITY")
        self.assertEqual(decision.action,"NO_TRADE")
    def test_range_uses_mean_reversion_only(self):
        rows=[candle(100+(i%4-2)*0.1) for i in range(100)]
        decision=route_signal("BTC-USDT",rows)
        self.assertEqual(decision.regime,"RANGE")
        self.assertEqual(decision.strategy,"mean_reversion")
        self.assertFalse(decision.execution_enabled)

if __name__=="__main__":
    unittest.main()
