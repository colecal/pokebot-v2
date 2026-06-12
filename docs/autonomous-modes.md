# Autonomous modes

Four operating modes, configured **per watchlist item** via `mode:`. Autonomy is granted by environment, never by retailer popularity or urgency.

## `sandbox_autonomous`

Full end-to-end autonomy against the **local mock retailer** (`packages/mock-retailers`). The agent searches, validates limits, adds to cart, applies promos, fills test shipping/payment fixtures, places the order and captures the confirmation. Mock CAPTCHA and queue pages may be demo-completed (POL-021) — they are cooperative pages that exist to exercise agent behavior, with answers exposed in markup. Nothing in this mode can touch a real store: the mock adapter's `base_url` is localhost.

## `owned_store_autonomous`

The same autonomy against a storefront **you own**. Three locks must open:

1. **Domain allowlist** — `owned_store.domains` in the watchlist file; the adapter's host must match (POL-020).
2. **Proof of control** — the config names an env var (default `POKEBOT_OWNED_STORE_TOKEN`), optionally pinned to a SHA-256 in the signed config. Unset/incorrect token ⇒ every action is blocked.
3. **Payment** — test fixtures by default. Real payment additionally requires `production_payment_approved: true` in the proof-of-controlled config (POL-043), and you must wire your own `PaymentProvider`; the repo deliberately ships none (`loadProductionPayment()` throws).

## `approved_api_autonomous`

Purchasing through an **official, retailer-sanctioned commerce API** under a partner agreement. No browser is involved: `ScopedCommerceClient` declares each call's required scope (`products:read`, `inventory:read`, `orders:create`) and the engine blocks anything not granted (POL-030). Price/quantity/spending limits apply to `orders:create` exactly as to browser checkout. A mock provider (`MockCommerceApiProvider`) ships for tests and demos; see [approved-api-checkout.md](approved-api-checkout.md).

## `third_party_user_assisted`

The only mode real retailers allow (and the registry rejects third-party adapters claiming anything else). The agent may: search compliant sources, open product pages, check availability/price within polite polling limits, snapshot, and notify. It then **pauses** with a handoff panel. Login, CAPTCHA, queues, payment and the final purchase are yours. After you act, the agent may only *observe* (e.g. confirm that a confirmation page appeared) — the state machine has no path from `NEEDS_HUMAN_ACTION` back into sensitive automation.

## How full autonomy works in sandbox/owned modes

Autonomy is not a flag — it is the conjunction of: adapter `allowed_modes` ∋ mode, capability flags for each step, mode-specific rules (proof of control, mock-only captcha), limit rules (price/quantity/spend), test-payment enforcement, and active trace audit. Remove any one and `place_order` is blocked. This makes the demo honest: the same engine that grants sandbox autonomy is the one that denies it everywhere else, and the e2e suite proves both directions.
