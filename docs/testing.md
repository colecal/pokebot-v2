# Testing

```bash
npm run typecheck          # tsc --noEmit across the monorepo
npm run test:unit          # vitest, tests/unit
npm run test:integration   # vitest, tests/integration (boots the mock store in-process)
npm run test:e2e           # @playwright/test, tests/e2e (mock store via webServer)
npm run test:all
```

## Unit (`tests/unit`)

- **policy-rules** — 70+ cases: every forbidden technique × every mode; assisted-mode blocks; forged third-party capabilities (POL-003); price/quantity/spending limits; test-payment and trace-audit gates; proof of control; API scopes; abusive polling; default deny; decision-sink behavior; audit-field completeness.
- **capabilities** — third-party defaults; registry rejection of forged checkout/captcha/queue/mode/human-gate declarations.
- **state-machine** — full happy path, all 23 states, invalid skips, terminal states, the `NEEDS_HUMAN_ACTION` no-resume guarantee, polling self-loop, resume-at-state.
- **watchlists / spending / persistence / notifications / reliability** — parsing & matching, limits, crash-recovery queries, idempotency, backoff/retry/rate-limit/circuit-breaker.

## Integration (`tests/integration`)

- **mock-retailer** — HTTP contract: search/product markup, availability states, malformed data, price flux, OOS-after-add, 429, flaky 503 recovery, admin hooks.
- **api-mode** — approved-API purchase happy path; **missing `orders:create` scope blocks the order**; price limit; unavailable inventory; persisted state history.

## E2E (`tests/e2e`, real Chromium)

- **sandbox-checkout** — full autonomous checkout (order recorded on both sides, every sensitive decision logged, state history complete); promo application; price-limit stop; OOS stop; spending-limit block on a second order.
- **sandbox-captcha-queue** — mock CAPTCHA and queue demo-completed under POL-021, with the allow decision logged.
- **owned-store** — purchase succeeds with verified proof + allowlisted domain; blocked with a wrong token; blocked off-allowlist.
- **blocked-actions** — the regression suite for every unsafe action:
  - third-party mode: CAPTCHA solve, queue advance, payment, final purchase all throw `PolicyViolationError`, all logged under POL-010, zero orders reach the store
  - forged third-party capability flags still cannot purchase in sandbox mode (POL-003)
  - owned-store without proof of control is fully blocked (POL-020)
  - an orchestrated assisted run ends at the human handoff with no sensitive action allowed
  - stealth/evasion techniques blocked in every mode (POL-000)

## Conventions

Add a regression test whenever a new blocked action or rule is introduced: one unit test at the engine level and, if browser-reachable, one e2e test proving the block with a real page. Policy violations must never be retried (`withRetries` tests pin this).
