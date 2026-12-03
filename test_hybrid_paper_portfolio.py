import unittest
from hybrid_paper_portfolio import run_paper_portfolio

def rows(prices, start=1):
    out=[]
    for i,p in enumerate(prices):
        out.append({"timestamp":(start+i)*3600_000,"open":p,"high":p*1.03,"low":p*.97,"close":p,"volume":100})
    return out

class PaperPortfolioTests(unittest.TestCase):
    def test_next_bar_open_entry_and_deterministic(self):
        data={"BTC-USDT":rows([100,100,101,102,103])}
        signals={"BTC-USDT":{0:{"side":"LONG","stop_distance":1,"strategy":"test"}}}
        a=run_paper_portfolio(data,signals)
        b=run_paper_portfolio(data,signals)
        self.assertEqual(a,b)
        entry=next(x for x in a["ledger"] if x["type"]=="ENTRY")
        self.assertEqual(entry["timestamp"],data["BTC-USDT"][1]["timestamp"])
        exit_row=next(x for x in a["ledger"] if x["type"]=="EXIT")
        self.assertAlmostEqual(exit_row["net_pnl_usdt"],
                               exit_row["gross_pnl_usdt"]-exit_row["entry_fee_usdt"]-exit_row["exit_fee_usdt"]+exit_row["funding_pnl_usdt"])
        self.assertAlmostEqual(a["net_pnl_usdt"],sum(x["net_pnl_usdt"] for x in a["ledger"] if x["type"]=="EXIT"))
        self.assertFalse(a["execution_enabled"])
        self.assertEqual(a["orders_submitted"],0)

    def test_equity_curve_marks_open_position_and_drawdown_uses_adverse_mark(self):
        data={"BTC-USDT":rows([100,100,80,80])}
        signals={"BTC-USDT":{0:{"side":"LONG","stop_distance":50}}}
        result=run_paper_portfolio(data,signals)
        curve=result["equity_curve"]
        open_bar=curve[2]
        self.assertLess(open_bar["marked_equity_usdt"],open_bar["equity_usdt"])
        self.assertLess(open_bar["unrealized_pnl_usdt"],0)
        self.assertLess(open_bar["adverse_equity_usdt"],open_bar["marked_equity_usdt"])
        self.assertGreater(result["max_drawdown_pct"],0)
        self.assertEqual(result["open_positions_at_end"],0)

    def test_stop_first_when_stop_and_target_both_hit(self):
        data={"BTC-USDT":rows([100,100,100,100])}
        data["BTC-USDT"][1]["high"]=105
        data["BTC-USDT"][1]["low"]=95
        signals={"BTC-USDT":{0:{"side":"LONG","stop_distance":1}}}
        result=run_paper_portfolio(data,signals)
        exit_row=next(x for x in result["ledger"] if x["type"]=="EXIT")
        self.assertEqual(exit_row["reason"],"STOP_LOSS")

    def test_funding_sign_is_correct_for_long_and_short(self):
        data={"BTC-USDT":rows([100,100,100,100])}
        event=[{"timestamp":data["BTC-USDT"][2]["timestamp"],"rate":0.01}]
        long=run_paper_portfolio(data,{"BTC-USDT":{0:{"side":"LONG","stop_distance":10}}},{"BTC-USDT":event})
        short=run_paper_portfolio(data,{"BTC-USDT":{0:{"side":"SHORT","stop_distance":10}}},{"BTC-USDT":event})
        lf=next(x for x in long["ledger"] if x["type"]=="FUNDING")["cashflow_usdt"]
        sf=next(x for x in short["ledger"] if x["type"]=="FUNDING")["cashflow_usdt"]
        self.assertLess(lf,0)
        self.assertGreater(sf,0)

    def test_funding_is_applied_once_and_reconciles_to_final_equity(self):
        data={"BTC-USDT":rows([100,100,100,100,100])}
        events={"BTC-USDT":[
            {"timestamp":data["BTC-USDT"][2]["timestamp"],"rate":0.001},
            {"timestamp":data["BTC-USDT"][3]["timestamp"],"rate":0.001},
        ]}
        result=run_paper_portfolio(
            data,{"BTC-USDT":{0:{"side":"LONG","stop_distance":20}}},events
        )
        funding_rows=[x for x in result["ledger"] if x["type"]=="FUNDING"]
        exits=[x for x in result["ledger"] if x["type"]=="EXIT"]
        self.assertEqual(len(funding_rows),2)
        self.assertEqual(len(exits),1)
        self.assertAlmostEqual(
            result["final_equity_usdt"]-result["initial_equity_usdt"],
            sum(x["net_pnl_usdt"] for x in exits),
            places=8,
        )
        self.assertAlmostEqual(
            result["funding_pnl_usdt"],
            sum(x["cashflow_usdt"] for x in funding_rows),
            places=8,
        )

    def test_position_and_risk_caps(self):
        data={"BTC-USDT":rows([100]*5),"ETH-USDT":rows([100]*5),"SOL-USDT":rows([100]*5)}
        signals={k:{0:{"side":"LONG","stop_distance":0.01}} for k in data}
        result=run_paper_portfolio(data,signals)
        entries=[x for x in result["ledger"] if x["type"]=="ENTRY"]
        self.assertLessEqual(len(entries),2)
        self.assertTrue(all(x["notional_usdt"] <= 100.1 for x in entries))
        self.assertTrue(all(x["risk_budget_usdt"] <= 2.5 for x in entries))

    def test_rejects_unsynchronized_markets(self):
        data={"BTC-USDT":rows([100]*3),"ETH-USDT":rows([100]*3,start=2)}
        with self.assertRaises(ValueError):
            run_paper_portfolio(data,{})

    def test_rejects_invalid_candles(self):
        data={"BTC-USDT":rows([100]*3)}
        data["BTC-USDT"][1]["high"]=1
        with self.assertRaises(ValueError):
            run_paper_portfolio(data,{})

    def test_rejects_funding_event_missing_required_field(self):
        data={"BTC-USDT":rows([100,100,100])}
        with self.assertRaisesRegex(ValueError, "timestamp and rate"):
            run_paper_portfolio(data, {}, {"BTC-USDT":[{"timestamp":7200000}]})

    def test_rejects_non_finite_funding_rate(self):
        data={"BTC-USDT":rows([100,100,100])}
        with self.assertRaisesRegex(ValueError, "must be finite"):
            run_paper_portfolio(data, {}, {"BTC-USDT":[{"timestamp":7200000,"rate":float("nan")}]})

    def test_rejects_duplicate_funding_timestamps(self):
        data={"BTC-USDT":rows([100,100,100])}
        events=[{"timestamp":7200000,"rate":0.001},{"timestamp":7200000,"rate":0.002}]
        with self.assertRaisesRegex(ValueError, "duplicate funding timestamp"):
            run_paper_portfolio(data, {}, {"BTC-USDT":events})

    def test_rejects_funding_for_unknown_instrument(self):
        data={"BTC-USDT":rows([100,100,100])}
        with self.assertRaisesRegex(ValueError, "no matching candle series"):
            run_paper_portfolio(data, {}, {"ETH-USDT":[{"timestamp":7200000,"rate":0.001}]})

    def test_daily_stop_resets_from_prior_close_marked_equity(self):
        start = 1767304800000  # 2026-01-01 22:00 UTC
        def narrow(bars):
            return [{"timestamp":start+i*3600_000,"open":op,"high":max(op,close)*1.001,
                     "low":min(op,close)*0.999,"close":close,"volume":100}
                    for i,(op,close) in enumerate(bars)]
        btc = narrow([(100,100),(100,90),(90,90),(90,90)])
        eth = narrow([(100,100)]*4)
        signals = {
            "BTC-USDT": {0:{"side":"LONG","stop_distance":100}},
            "ETH-USDT": {2:{"side":"LONG","stop_distance":10}},
        }
        result = run_paper_portfolio({"BTC-USDT":btc,"ETH-USDT":eth},signals)
        entries = [x for x in result["ledger"] if x["type"]=="ENTRY"]
        # The BTC loss occurred before midnight. A flat new UTC day must not
        # charge that already-existing unrealized loss to the new day's limit.
        self.assertIn("ETH-USDT",[x["instrument"] for x in entries])

    def test_concurrent_positions_each_receive_funding_once(self):
        btc = rows([100,100,100,100,100])
        eth = rows([200,200,200,200,200])
        ts = btc[2]["timestamp"]
        data = {"BTC-USDT":btc,"ETH-USDT":eth}
        signals = {
            "BTC-USDT": {0:{"side":"LONG","stop_distance":20}},
            "ETH-USDT": {0:{"side":"SHORT","stop_distance":40}},
        }
        funding = {
            "BTC-USDT":[{"timestamp":ts,"rate":0.001}],
            "ETH-USDT":[{"timestamp":ts,"rate":0.001}],
        }
        result = run_paper_portfolio(data,signals,funding)
        settlements = [x for x in result["ledger"] if x["type"]=="FUNDING"]
        self.assertEqual(len(settlements),2)
        self.assertEqual({x["instrument"] for x in settlements},{"BTC-USDT","ETH-USDT"})
        self.assertLess(next(x["cashflow_usdt"] for x in settlements if x["instrument"]=="BTC-USDT"),0)
        self.assertGreater(next(x["cashflow_usdt"] for x in settlements if x["instrument"]=="ETH-USDT"),0)
        exits = [x for x in result["ledger"] if x["type"]=="EXIT"]
        self.assertEqual(len(exits),2)
        self.assertAlmostEqual(
            result["final_equity_usdt"]-result["initial_equity_usdt"],
            sum(x["net_pnl_usdt"] for x in exits),
            places=8,
        )

    def test_weekly_stop_resets_from_prior_close_marked_equity(self):
        start = 1767564000000  # 2026-01-04 22:00 UTC (Sunday)
        def narrow(bars):
            return [{"timestamp":start+i*3600_000,"open":op,"high":max(op,close)*1.001,
                     "low":min(op,close)*0.999,"close":close,"volume":100}
                    for i,(op,close) in enumerate(bars)]
        btc = narrow([(100,100),(100,94),(94,94),(94,94)])
        eth = narrow([(100,100)]*4)
        signals = {
            "BTC-USDT": {0:{"side":"LONG","stop_distance":100}},
            "ETH-USDT": {2:{"side":"LONG","stop_distance":10}},
        }
        result = run_paper_portfolio({"BTC-USDT":btc,"ETH-USDT":eth},signals)
        entries = [x for x in result["ledger"] if x["type"]=="ENTRY"]
        # The BTC unrealized loss belongs to the prior ISO week; it must not
        # consume the new week's loss allowance after the Monday boundary.
        self.assertIn("ETH-USDT",[x["instrument"] for x in entries])

    def test_rejects_fractional_candle_timestamp(self):
        data={"BTC-USDT":rows([100,100,100])}
        data["BTC-USDT"][1]["timestamp"] += 0.5
        with self.assertRaisesRegex(ValueError, "integer timestamp"):
            run_paper_portfolio(data, {})

if __name__ == "__main__":
    unittest.main()
