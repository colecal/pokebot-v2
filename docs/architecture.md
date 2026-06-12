# Architecture

## Design principles

1. **Policy is a hard gate, not advice.** Every browser and API action is declared as a `ProposedAction` and must clear `PolicyEngine.enforce()` before any Playwright or HTTP call runs. Blocked actions throw and never touch the page.
2. **Defense in depth.** Safety does not rest on one layer: adapter capability declarations, registry validation, mode gating, and engine rules each independently prevent unsafe actions (see `POL-003`: even a third-party adapter with forged "checkout_supported: true" flags cannot purchase).
3. **Local-first.** Everything runs on a laptop: SQLite (`node:sqlite`, zero native deps), a local mock retailer, JSON-line logs, an in-process metrics registry.
4. **Auditable by construction.** Every policy decision (allow *and* block) is persisted with timestamp, trace id, mode, retailer, action, rule id, reason and a recommended safe alternative.

## Package graph

```
policy-engine ◄── retailer-adapters ◄──┐
     ▲                ▲                │
     │                │                │
browser-automation ◄──┴── agent-orchestrator ──► notifications ──► persistence
     ▲                          │   │                                  ▲
observability ◄─────────────────┘   ├──► checkout (state machine)      │
commerce-api ◄──────────────────────┤    payment-fixtures              │
watchlists ◄────────────────────────┘    evaluation ◄──────────────────┘
mock-retailers (standalone express app, no framework deps)
```

## The agent loop

`AgentOrchestrator.runWatchlist()` per item × retailer:

1. **LOAD_WATCHLIST → SELECT_RETAILER → VERIFY_POLICY_MODE** — adapter looked up in the registry (which rejected invalid capability declarations at registration); a probe decision verifies the mode is permitted for this retailer before any page is touched.
2. **SEARCH_PRODUCT / OPEN_PRODUCT_PAGE** — watchlists with a pinned `product_url` skip search.
3. **CHECK_AVAILABILITY** — self-loop for bounded polling, each poll re-cleared against `min_poll_interval_ms` (POL-011).
4. **VALIDATE_PRICE / VALIDATE_QUANTITY** — spending tracker pre-checks; the engine re-checks the same limits on every cart/order action.
5. Mode fork:
   - **third_party_user_assisted** → `NEEDS_HUMAN_ACTION`: handoff panel, notification, optional post-human *observation only*.
   - **sandbox/owned** → ADD_TO_CART → REVIEW_CART → APPLY_ALLOWED_PROMOS → checkout-gate handling (mock captcha/queue, POL-021) → ENTER_SHIPPING_FIXTURE → ENTER_TEST_PAYMENT_FIXTURE → REVIEW_ORDER → PLACE_ORDER → CAPTURE_CONFIRMATION.
   - **approved_api** → the same audit states, executed as scoped API calls via `ScopedCommerceClient`.
6. **SEND_NOTIFICATION → RECORD_RESULT → DONE** (or FAILED / BLOCKED_BY_POLICY / NEEDS_HUMAN_ACTION).

Every transition is validated against an explicit table (`packages/checkout/src/state-machine.ts`) and persisted; `NEEDS_HUMAN_ACTION` may only be followed by observation/recording states — sensitive automation can never "resume" past a human pause.

## Reliability

- exponential backoff with full jitter (`backoffDelayMs`)
- retry budgets that **never retry policy violations**
- per-retailer token-bucket rate limiters (from each adapter's `rate_limit_policy`)
- per-retailer circuit breakers (open after consecutive failures, half-open after cooldown)
- idempotent cart actions and notifications (UNIQUE-keyed in SQLite, crash-safe)
- crash recovery: interrupted attempts are detected from SQLite on startup and closed out honestly (`outcome: interrupted`) before re-running

## Observability

- JSONL structured logs with `trace_id` propagation (`artifacts/logs/`)
- counters + latency histograms (`MetricsRegistry`), exposed at the dashboard's `/metrics`
- screenshots on action failure and at order confirmation (`artifacts/screenshots/`)
- Playwright traces retained on e2e failure
- order-simulation reports (`npm run report`) aggregating outcomes, blocked rules, spend and handoffs
