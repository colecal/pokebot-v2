# pokebot-v2

An **interactive Playwright automation builder** for collectible-product
checkout workflows, built on TypeScript and SQLite. You program automation by
*doing it* in a live browser — each command appends and runs a step — then save
and replay the flow, fully autonomously, with a live dashboard.

Automation is authored **one way**: as a **Flow** of steps (click, fill, wait,
advance queue, enter payment, place order, or hand a page to Claude+Playwright
via a `prompt` step). No YAML watchlists, no per-retailer config.

## Quick start

```bash
npm install
npx playwright install chromium

npm run mock-retailer                                              # a local target to practice on
npm run build:flow -- --name checkout --url http://127.0.0.1:4310  # opens a browser + REPL
npm run demo:flow                                                  # replay the bundled flow + live dashboard
```

In the `flow>` REPL: `goto`, `click`, `fill`, `wait`, `queue`, `pay`, `place`,
`prompt`, then `save`. Full command reference: [docs/flow-builder.md](docs/flow-builder.md).

## The one safeguard kept

Non-sensitive steps run anywhere. **Autonomous purchase steps** — advance-queue,
payment, place-order — only execute against a target you're authorized to
automate:

| Target | Sensitive steps |
|---|---|
| `localhost` / `127.0.0.1` (sandbox, your dev server) | run freely |
| a site you own (`i_own_this` + `POKEBOT_FLOW_TOKEN`) | run freely |
| an allowlisted host (`POKEBOT_AUTHORIZED_HOSTS` + token) | run freely |
| any other external host | **pause** (no auto-purchase) |

That single check is the difference between an automation framework for the
sites you control — including the new website you're building — and a universal
checkout bot. See [docs/flow-builder.md](docs/flow-builder.md#authorization-the-one-safeguard-kept).

## Run a saved flow

```bash
npm run run:flow -- flows/checkout.json [--headed] [--dashboard] [--port 4320]
pokebot show flows/checkout.json     # print steps + authorization status
```

With `--dashboard`, each step streams to a live status card over SSE
([docs/dashboard.md](docs/dashboard.md)).

## Tests

```bash
npm run typecheck        # tsc --noEmit
npm run test             # unit + integration (vitest)
npm run test:e2e         # Playwright: sandbox checkout, mock captcha/queue, blocked-action regressions
npm run test:all
```

## Repository layout

The **flow builder is the authoring path**; the packages below it are the
runtime engine it executes on.

```
packages/flow-builder        Flow schema, interactive REPL builder, runner, prompt-handler seam, authorization
apps/cli                     `build` (interactive) · `run` · `show`
apps/local-dashboard         live SSE dashboard (one card per running flow/agent) + /metrics
packages/browser-automation  Playwright launch helpers + page detectors
packages/mock-retailers      "PokéMall" mock store (a safe local target): stock states, queue/captcha/login, faults
packages/persistence         SQLite store (node:sqlite)
packages/observability       JSON logs, trace ids, metrics, the live AgentStatusHub
packages/notifications       console/desktop/email-stub/discord-stub, idempotent fan-out
tests/{unit,integration,e2e} 170+ tests
docs/                        flow-builder, dashboard, deployment, security, …
```

The monitoring engine (`agent-orchestrator`, `policy-engine`, `checkout`,
`watchlists`, `commerce-api`, …) remains available as a library and is covered
by the existing tests, but flows are now the way you set up automation.

## Documentation

- [docs/flow-builder.md](docs/flow-builder.md) — the interactive builder, step reference, prompt steps, authorization
- [docs/dashboard.md](docs/dashboard.md) — the live status dashboard (SSE)
- [docs/architecture.md](docs/architecture.md) — runtime engine internals
- [docs/deployment.md](docs/deployment.md) — running locally and in CI
- [docs/security.md](docs/security.md) — threat model and safeguards
