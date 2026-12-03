# Public hybrid portfolio research workflow

The manually triggered GitHub Actions workflow collects a bounded sample of public OKX 1H Spot/USDT-M Swap candles and historical funding settlements, aligns every included instrument to the exact common completed-candle timestamps, and runs the hybrid paper portfolio runner.

- Market limit: 1-20; default 10.
- Public endpoints only; no API key, account access, private endpoint, Demo order, or Live order.
- Funding history is loaded for included perpetual instruments; a short candidate is blocked by the runner if no historical funding events are supplied.
- Output artifact contains the exact aligned input dataset and the paper portfolio report, retained for 7 days.
- Workflow is manual dispatch only. It does not schedule itself or publish to Production.
- The report is a bounded historical sample, not proof of strategy profitability or authorization to trade Live.
