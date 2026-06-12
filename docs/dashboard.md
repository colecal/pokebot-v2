# Live multi-agent dashboard

`pokebot watch` runs a **fleet** of long-lived agents and a real-time dashboard
in one process, so the dashboard shares the agents' in-memory status hub and
updates instantly.

```bash
npm run watch                                  # examples/watchlist.fleet.yaml, dashboard on :4320
npx tsx apps/cli/src/main.ts watch \
  --watchlist <file> [--port 4320] [--cooldown <seconds>] [--cycles <n>] [--headed] [--db <path>]
```

- `--cooldown <seconds>` — override the per-item `cooldown_minutes` between monitor cycles (handy for demos).
- `--cycles <n>` — stop each agent after N cycles (bounded run; the process exits when all agents settle).
- `--headed` — show the browser windows.

## How it works

```
Supervisor ── one async loop per (item × retailer) ──► AgentOrchestrator.runItem(…, { agentId })
     │                                                          │
     │  cooldown between cycles until terminal outcome          │ reports status + events
     ▼                                                          ▼
AgentStatusHub  ◄───────────────────────────────────────────────
     │  subscribe()                       upsert()/event()
     ▼
Dashboard /events (SSE) ──► browser: one card per agent + live event feed
```

- **Supervisor** (`@pokebot/agent-orchestrator`) spawns an agent per item×retailer, re-running the monitor each cooldown until a terminal outcome (`purchased`, `awaiting_human`, `blocked_by_policy`, …). It's concurrent and cancellable (`stop()` / Ctrl+C).
- **AgentStatusHub** (`@pokebot/observability`) is an in-process pub/sub holding current status per agent plus a ring buffer of recent events. The orchestrator reports a status update on every checkout state transition and a discrete event on the notable moments (in stock, handoff, purchased, blocked, error, cooldown).
- **Dashboard** (`@pokebot/local-dashboard`) streams the hub over Server-Sent Events. The page is dependency-free vanilla JS.

## Agent phases (card colour)

| Phase | Meaning |
|---|---|
| `monitoring` | searching / checking availability & price |
| `cooldown` | waiting out the per-item interval before the next check (shows a live countdown) |
| `checkout` | autonomous checkout in progress (sandbox / owned / API) |
| `handoff` | in stock on a third-party retailer — **your turn**; card shows "Open & checkout →" |
| `done` | autonomous order completed |
| `blocked` | stopped by the policy engine (e.g. price over limit, config issue) |
| `error` | failed (no adapter, unreadable page, retries exhausted) |

## Endpoints

- `GET /` — the live dashboard
- `GET /events` — SSE stream (`snapshot`, then `status` / `event` messages)
- `GET /api/agents` — current fleet snapshot as JSON
- `GET /api/report` — order-simulation report
- `GET /api/decisions?trace_id=…` — policy decisions
- `GET /api/orders` — recorded orders
- `GET /metrics` — Prometheus-format counters & latency histograms

## Standalone (persisted) view

`npm run dashboard` serves the same UI over an existing SQLite database without
running agents — useful for inspecting a past run. Live agent cards only appear
when the dashboard shares a process (and therefore a status hub) with the
supervisor, i.e. under `pokebot watch`.

## Pointing agents at real retailers

Set a watchlist item's `mode: third_party_user_assisted` and list real
`retailer_ids` (e.g. `pokemon_center`, `target`). Those agents monitor stock
within polite rate limits and, on a hit, flip to the **handoff** phase with the
product deep-link — the policy engine still blocks the agent from solving
CAPTCHAs, advancing queues, paying or placing the order. The dashboard
experience is identical; only the final click is yours.
