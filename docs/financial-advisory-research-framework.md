# Financial Advisory Research Framework

## Purpose and scope

This document defines an evidence-led educational framework for financial analysis and investment research. It is not a license to provide regulated investment advice, manage client assets, or execute transactions. The system must distinguish financial education, general market research, personalized recommendations, and regulated advisory activity.

For the current OKX research project, the permitted scope remains public OKX Spot market data, historical research, backtesting, and paper observation. No authenticated account access, order placement, transfer, withdrawal, margin, futures, or live trading is authorized by this framework.

## Professional conduct principles

Use the CFA Institute Code of Ethics and Standards of Professional Conduct as a professional benchmark:

- Put client interests before the interests of the analyst, platform, or product provider.
- Exercise diligence, independence, objectivity, and a reasonable research basis.
- Explain assumptions, uncertainty, fees, conflicts, and material risks.
- Present performance fairly, accurately, and completely; do not cherry-pick periods or omit failed experiments.
- Protect confidential client information.
- Never promise returns or imply that a backtest establishes future performance.

Primary references:
- CFA Institute Code and Standards: https://www.cfainstitute.org/standards/professionals/code-ethics-standards
- Standard III(C), Suitability: https://www.cfainstitute.org/standards/professionals/code-ethics-standards/standards-of-practice-iii-c
- Standard V(A), Diligence and Reasonable Basis: https://www.cfainstitute.org/standards/professionals/code-ethics-standards/standards-of-practice-v-a
- Standard III(A), Loyalty, Prudence, and Care: https://www.cfainstitute.org/standards/professionals/code-ethics-standards/standards-of-practice-iii-a

## Client discovery and Investment Policy Statement (IPS)

Before any personalized investment recommendation, collect and periodically refresh:

1. Investment purpose and measurable goals.
2. Time horizon and planned cash-flow needs.
3. Income stability, assets, liabilities, emergency reserves, and liquidity needs.
4. Investment knowledge and experience, including experience with volatile or complex products.
5. Risk capacity (financial ability to absorb loss) separately from risk tolerance (willingness to experience loss).
6. Return expectations and acceptable drawdown, stated in monetary and percentage terms.
7. Legal, tax, jurisdictional, ethical, and product restrictions.
8. Existing portfolio holdings and concentration/correlation exposures.

Record the agreed mandate in an IPS. Do not infer a client's risk profile from age, income, or a short questionnaire alone. Resolve contradictions with follow-up questions. If information is incomplete, do not issue a personalized allocation recommendation.

### Minimum IPS fields

- Client objectives and priority order
- Base currency and reporting convention
- Investment horizon and liquidity schedule
- Risk capacity and risk tolerance
- Maximum acceptable portfolio drawdown
- Strategic asset allocation ranges and concentration limits
- Permitted and prohibited instruments
- Rebalancing policy and review frequency
- Fees, taxes, and implementation constraints
- Benchmark and performance measurement method
- Approval, recordkeeping, and exception process

## Investment analysis standard

Every research note must include:

- Decision question and scope
- Data source, timestamp, coverage, and known limitations
- Fundamental, macro, market-structure, and/or technical rationale as appropriate
- Base, upside, and downside scenarios
- Probability estimates only when a defensible calibration method exists
- Expected return range and loss scenarios, not a single-point promise
- Fees, spread, slippage, liquidity, taxes, and other implementation costs
- Benchmark comparison and risk measures
- Key assumptions, invalidation conditions, and review date
- Conflicts of interest and analyst disclosures

A recommendation is not ready if its evidence cannot be independently reproduced or if its suitability cannot be assessed against the client's total portfolio.

## Risk framework

Report at minimum:

- Volatility and downside volatility
- Maximum drawdown and drawdown duration
- Expected shortfall / CVaR where data and assumptions support it
- Concentration and correlation
- Liquidity and gap risk
- Counterparty, custody, operational, cyber, and regulatory risks
- Stress scenarios and sensitivity to fees/slippage

Risk capacity must not be replaced by a simple risk-tolerance label. A client may be psychologically comfortable with risk but financially unable to absorb a large loss.

## OKX Spot research controls

The existing research lab is a hypothesis-testing tool, not an investment adviser or execution engine. Improve it in this order:

1. Add a Market Regime layer using completed candles only. Candidate inputs: EMA50/EMA200 slope and ordering, ADX, ATR%, realized volatility, and volume features.
2. Specify regime labels and thresholds before evaluation. Include an UNKNOWN/TRANSITION state; do not force every market into a confident label.
3. Report regime duration, transition frequency, and confusion/instability diagnostics. Avoid using future data to label the past.
4. Evaluate each fixed strategy separately by regime and asset, with the same fee/slippage assumptions and chronological splits.
5. Add risk-matched benchmarks and compare return, volatility, maximum drawdown, and downside risk.
6. Extend history across multiple market conditions before drawing conclusions. The current 2,220 one-hour-candle sample is only about 92.5 days and is not a full market-cycle sample.
7. Keep a final untouched chronological holdout. Do not tune thresholds against it.
8. Record all experiments, including failures. Do not promote based on the best result among many trials.
9. Require paper observation and operational review after research gates pass. A research gate never enables live trading.

### Regime feature definitions (research candidates)

- EMA trend: ordering and normalized slope of EMA50 and EMA200.
- ADX: trend-strength descriptor; it does not identify direction by itself.
- ATR%: ATR divided by close, useful for scaling volatility across price levels.
- Realized volatility: rolling standard deviation of returns, annualized only with an explicit sampling convention.
- Volume: relative volume against a trailing baseline; handle missing or abnormal volume carefully.

No indicator should be treated as a standalone buy/sell instruction. Thresholds must be pre-registered and sensitivity-tested.

## Validation and model governance

- Use time-ordered train/validation/test splits.
- Use purging and embargo where labels or holding periods overlap.
- Preserve a final untouched test period.
- Track the number of strategies/features/parameter variants tried to assess selection bias.
- Compare against simple baselines and risk-matched benchmarks.
- Test robustness to stressed costs, missing data, stale data, and liquidity constraints.
- Monitor drift and performance decay; define suspension criteria before deployment.
- ML outputs may rank research hypotheses only. They must not directly submit exchange orders.

## Regulatory boundary and Vietnam context

Vietnam's Securities Law 54/2019/QH14 describes securities investment consultancy as a licensed professional business activity of securities companies (Article 72). The State Securities Commission is the licensing authority described in Article 70. This is a securities-law boundary; it should not be casually generalized to every digital asset or crypto activity. The legal treatment of crypto assets and related services may differ and evolve. Obtain current Vietnamese legal advice and check current official instruments before offering services, soliciting clients, handling assets, or marketing personalized recommendations.

References:
- State Securities Commission, Law on Securities 54/2019/QH14: https://ssc.gov.vn/webcenter/contentattachfile/idcplg?IdcService=GET_FILE&IsAttachment=1&Rendition=Law+on+securities&dDocName=APPSSCGOVVN162142990&dID=103246&filename=FINAL_Securities+Law+54_2019.pdf
- CFA Institute Standard III(C) suitability and Standard V(A) diligence (links above).

## Release and safety gates

- Work only on isolated feature branches and Preview environments.
- Never change Production Worker, DNS, D1 Production, or live secrets for research.
- Keep paper buys disabled by default; no real-money orders, withdrawals, or transfers.
- Do not provision potentially metered infrastructure until billing and cost boundaries are verified.
- Require tests, security review, reproducible artifacts, and rollback plan before any release review.
- A passing research report is not deployment approval.

## Research conclusion template

Every report should end with one of these states:

- INSUFFICIENT_DATA
- RESEARCH_ONLY
- PAPER_OBSERVATION_CANDIDATE_ONLY
- SUSPENDED

Never label a strategy “profitable” solely because its historical backtest is positive. State the tested period, sample size, assumptions, costs, drawdown, benchmark, out-of-sample results, and unresolved risks.
