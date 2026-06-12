# pokebot-v2

A **compliance-first autonomous commerce framework** for Pokémon TCG and collectible-product workflows, built on TypeScript, Playwright and SQLite.

The system is *fully autonomous where it is authorized to be* — local mock retailers, stores you can prove you own, and official retailer-sanctioned commerce APIs — and *strictly human-assisted everywhere else*. On real third-party retailers (Pokémon Center, Walmart, Target, Best Buy, GameStop, Amazon) the agent monitors availability, opens product pages, prepares context and notifies you; **a human performs login, CAPTCHA, queues, payment and the final purchase**. This is enforced by a hard policy engine, not by convention. See [docs/policy-engine.md](docs/policy-engine.md) and [docs/autonomous-modes.md](docs/autonomous-modes.md) for the full rationale.

## Quick start

```bash
npm install
npx playwright install chromium

# Terminal 1: the local mock retailer ("PokéMall")
npm run mock-retailer            # http://127.0.0.1:4310

# Terminal 2: run a FLEET of monitoring agents with a LIVE dashboard
npm run watch                    # opens http://127.0.0.1:4320 — one live card per agent
#   …or a bounded demo that exits on its own:
npm run watch:demo

# Or a single one-shot autonomous checkout against the mock
npm run demo:sandbox
npm run report                   # order-simulation report from SQLite
```

### Live multi-agent dashboard

`npm run watch` starts one long-lived agent per (watchlist item × retailer) and
serves a real-time dashboard. Each agent card streams its current phase
(monitoring → cooldown → checkout → done / **handoff** / blocked), product,
price, availability, cycle count and a live countdown to the next check, with an
event feed on the side. Agents that find stock on a third-party retailer surface
an **"Open & checkout →"** button — the agent gets you to the front of the line
fast; you complete the purchase. Agents in sandbox/owned/API modes complete
checkout autonomously and the card goes green. Status streams over SSE
(`/events`); see [docs/dashboard.md](docs/dashboard.md).

The demo watches a Pokémon TCG watchlist ([examples/watchlist.sandbox.yaml](examples/watchlist.sandbox.yaml)), finds the *Scarlet & Violet 151 Elite Trainer Box* on the mock store, validates price/quantity/spending limits, adds to cart, fills test shipping and **test payment fixtures**, places the order, captures the confirmation, notifies you, and records everything — states, screenshots, metrics and every policy decision — in `data/pokebot.sqlite`.

## Operating modes

| Mode | Checkout | Payment | CAPTCHA/queue | Requirements |
|---|---|---|---|---|
| `sandbox_autonomous` | autonomous | test fixtures only | demo-solve **mock pages only** | local mock retailer |
| `owned_store_autonomous` | autonomous | test fixtures (production needs explicit approval) | demo-solve own mock pages | **proof of control** + domain allowlist |
| `approved_api_autonomous` | via official API only | API test tokens | n/a | granted API scopes |
| `third_party_user_assisted` | **human** | **human** | **detect & pause — never solve** | default for all real retailers |

## Tests

```bash
npm run typecheck        # tsc --noEmit
npm run test             # unit + integration (vitest)
npm run test:e2e         # Playwright: sandbox checkout, mock captcha/queue, blocked-action regressions
npm run test:all
```

The e2e suite includes regression tests proving that third-party final purchase, CAPTCHA solving, queue advancement and payment submission are blocked — including against an adapter with deliberately forged capability flags.

## Repository layout

```
apps/cli                     command-line agent runner + report
apps/local-dashboard         attempts/orders/policy-decision dashboard + /metrics
packages/policy-engine       hard enforcement layer (rules POL-000 … POL-101, default deny)
packages/retailer-adapters   capability model, registry, mock/owned/third-party/API adapters
packages/browser-automation  policy-checked Playwright wrapper + obstacle detectors
packages/agent-orchestrator  agent loop, state machine driver, handoff, reliability, recovery
packages/checkout            checkout state machine + spending tracker
packages/commerce-api        approved-API interface, scoped client, mock provider
packages/mock-retailers      "PokéMall" mock store: stock states, captcha/queue/login gates, faults
packages/watchlists          YAML/JSON watchlist schema and matching
packages/payment-fixtures    test-only cards & shipping fixtures
packages/notifications       console/desktop/email-stub/discord-stub, idempotent fan-out
packages/persistence         SQLite store (node:sqlite): attempts, decisions, orders, …
packages/observability       JSON logs, trace ids, counters & latency histograms
packages/evaluation          order-simulation reports
tests/{unit,integration,e2e} 150+ tests
docs/                        architecture, policy, modes, handoff, security, …
```

## Documentation

- [docs/architecture.md](docs/architecture.md) — packages, data flow, state machine
- [docs/policy-engine.md](docs/policy-engine.md) — every rule, decision logging, default deny
- [docs/autonomous-modes.md](docs/autonomous-modes.md) — what each mode may do and why
- [docs/retailer-adapters.md](docs/retailer-adapters.md) — capability model, adding adapters
- [docs/sandbox-checkout.md](docs/sandbox-checkout.md) — running the local demo
- [docs/approved-api-checkout.md](docs/approved-api-checkout.md) — integrating an official commerce API
- [docs/human-handoff.md](docs/human-handoff.md) — the pause/notify/observe contract
- [docs/testing.md](docs/testing.md) — test strategy and the blocked-action regression suite
- [docs/deployment.md](docs/deployment.md) — running locally and in CI
- [docs/security.md](docs/security.md) — threat model and safeguards
