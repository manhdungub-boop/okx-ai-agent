# OKX Preview Deployment Authorization — 2026-12-02

The repository owner authorized an isolated OKX Demo Preview deployment.

This trigger is intentionally limited to:
- Existing Worker: `okx-ai-agent-preview`
- Primary Cloudflare account: `92cf091bbac8b4879ec65feb30b4715b`
- Preview branch: `preview/integrate-oauth-with-pnl-freshness-v1`
- Wrangler config: `wrangler.jsonc`

Deployment invariants:
- `workers_dev=false` and `preview_urls=false`
- No routes or Cron triggers
- No `OKX_DEMO_EXECUTION_ENABLED=true`
- No `OKX_DEMO_ORDER_WRITES_ENABLED=true`
- Only the two dedicated SQLite Durable Object classes in the Preview config
- No Production Worker, DNS, D1, or Live OKX access

This deployment is for inert runtime and SQLite binding validation only. It does not authorize an order submission.