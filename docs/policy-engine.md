# Policy engine

`@pokebot/policy-engine` is the hard enforcement layer. **No browser or API action executes unless a rule explicitly allows it** — the engine is default-deny (`POL-999-default-deny`).

## Evaluation model

```ts
const decision = engine.evaluate(action, context); // always logged
engine.enforce(action, context);                   // throws PolicyViolationError on block
```

Rules run in priority order; the first verdict wins. `PolicyCheckedPage.perform()` and `ScopedCommerceClient` call `enforce()` before every underlying operation, so a buggy or malicious adapter implementation cannot bypass policy.

## Rule reference

| Rule | Effect |
|---|---|
| `POL-000-forbidden-technique` | Blocks in **every mode**: stealth plugins, fingerprint spoofing, evasion proxies, CAPTCHA outsourcing, queue bypassing, automated account creation, multi-account purchasing, purchase-limit circumvention, unauthorized scraping. Cooperative environments never need these. |
| `POL-001-mode-not-allowed-for-retailer` | The current mode must be in the adapter's `allowed_modes`. |
| `POL-002-outside-declared-capability` | Actions not covered by a declared capability flag are blocked. |
| `POL-003-real-retailer-cannot-claim-autonomy` | Defense in depth: `kind: third_party` can never receive `solve_captcha`, `advance_queue`, `enter_payment`, `place_order` — regardless of flags or mode. |
| `POL-010-assisted-mode-human-required` | In `third_party_user_assisted`: CAPTCHA, queue, login, shipping, payment, review, final purchase → blocked, with "hand off to a human" as the safe alternative. |
| `POL-011-abusive-polling` | Polling below the adapter's `min_poll_interval_ms` is blocked. |
| `POL-012-terms-restricted` | Retailers whose terms review is `restricted` permit observation only. |
| `POL-020-owned-store-proof-of-control` | Owned-store mode requires a verified proof token AND the host on the operator's domain allowlist. |
| `POL-021-captcha-queue-mock-only` | Demo CAPTCHA/queue completion is allowed **only** against mock/owned cooperative pages in sandbox/owned modes; everywhere else those actions are blocked. |
| `POL-030-approved-api-scope` | API calls require a granted scope; browser-side sensitive steps are senseless in API mode and blocked. |
| `POL-040/041/042` | Price ceiling, quantity ceiling, cumulative spending limit. |
| `POL-043-test-payment-only` | Payment must use test fixtures unless `production_payment_approved` in a proof-of-controlled owned-store config. |
| `POL-044-trace-audit-required` | `place_order` requires active decision auditing. |
| `POL-100 / POL-101` | The only allow rules: capability-checked checkout actions in autonomous modes, and observational actions everywhere. |

## Decision logging

Every decision — allowed or blocked — is fanned out to sinks wired by the orchestrator:

- SQLite `policy_decisions` table
- JSONL log line
- `policy_decisions_total{allowed,action,rule}` metric

Each record carries: `timestamp`, `trace_id`, `mode`, `retailer_id`, `attempted_action`, `allowed`, `policy_rule_id`, `reason`, `recommended_safe_alternative`, `detail`. A failing sink never converts a block into execution.

## Why third-party production checkout is not automated by default

Real retailers' terms of service prohibit automated purchasing; CAPTCHAs and queues exist precisely to require a human, and "winning" them with automation harms other customers and exposes the operator to account bans and legal risk. The framework therefore treats third-party autonomy as **architecturally impossible** rather than merely discouraged: the adapters don't implement checkout, the registry rejects capability declarations that claim it, and the engine blocks it twice more (POL-003, POL-010). The legitimate paths to autonomy are environments you own, sandboxes, or an official API agreement — all of which this framework supports first-class.
