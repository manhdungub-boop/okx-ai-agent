# Hybrid paper scan validation scope

The dedicated CI workflow compiles the public-data scanner and executes deterministic tests with injected candle and funding providers. These tests verify that a Futures short candidate is blocked unless a matching live USDT-M swap exists, both Spot and Swap data confirm the downtrend, and the current public funding rate is available. The workflow does not send orders or use authenticated account endpoints.
