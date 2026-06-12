# Sandbox checkout — running the local demo

## Prerequisites

```bash
npm install
npx playwright install chromium
```

## Run

```bash
# Terminal 1 — the mock retailer
npm run mock-retailer          # PokéMall on http://127.0.0.1:4310

# Terminal 2 — the agent
npm run demo:sandbox
# equivalent to:
#   npx tsx apps/cli/src/main.ts run --watchlist examples/watchlist.sandbox.yaml
```

Useful flags: `--headed` (watch the browser), `--promo PIKA10` (exercise APPLY_ALLOWED_PROMOS), `--polls 5` (availability polling), `--db data/other.sqlite`, `--interactive` (handoff panel waits for you).

## What the demo exercises

The watchlist matches the *Scarlet & Violet 151 Elite Trainer Box* ($49.99, in stock). The agent walks the full state machine and finishes `DONE / purchased` with a `MOCK-…` confirmation number. Try editing the watchlist to point at other fixtures:

| Product id | Scenario |
|---|---|
| `sv-151-etb` | happy path |
| `crown-zenith-etb` | low stock |
| `op-charizard` | out of stock → `not_available` |
| `expensive-upc` | $499.99 → `price_above_limit` |
| `oos-after-add` | goes out of stock during add-to-cart |
| `price-flux` | price changes between checks |
| `captcha-gated` | mock CAPTCHA before checkout (demo-solved under POL-021) |
| `queue-gated` | mock waiting-room queue (demo-advanced under POL-021) |
| `malformed` | broken product markup → graceful failure |

Fault endpoints: `/flaky` (two 503s then 200), `/timeout` (never responds), `/rate-limit` (429), `/login`. Test hooks: `POST /__admin/reset`, `POST /__admin/availability` (restock simulation), `GET /__admin/orders`.

## Inspecting logs, traces and metrics

- **Logs** — JSONL in `artifacts/logs/agent.jsonl`; every record carries `trace_id`. Filter one attempt: `grep trace_<id> artifacts/logs/agent.jsonl | jq .`
- **Policy decisions** — `npm run dashboard` → http://127.0.0.1:4320 (allow/block table with rule ids), or `sqlite3 data/pokebot.sqlite 'select * from policy_decisions'`, or `GET /api/decisions?trace_id=…`.
- **Metrics** — dashboard `/metrics` (Prometheus text): attempts by outcome, blocked-action counts, handoff counts, browser-action latency histograms, state-transition counters.
- **Screenshots** — `artifacts/screenshots/` on failures and at order confirmation.
- **Playwright traces** — retained on e2e failure under `test-results/`; open with `npx playwright show-trace <zip>`.
- **Report** — `npm run report` prints the order-simulation summary (outcomes, spend, blocked rules, handoffs).
