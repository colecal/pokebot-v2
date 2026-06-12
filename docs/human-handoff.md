# Human handoff

On third-party retailers (and any watchlist item with `require_manual_review: true`), the agent prepares context and then **pauses**. This document defines the contract.

## When the agent pauses

- the retailer is third-party (mode `third_party_user_assisted`) and the next step would be cart/checkout
- a CAPTCHA is detected (`captcha_detect_supported` — detection is always allowed; solving is not)
- a queue/waiting room is detected
- a login page is detected
- a payment form is detected
- a final order button is detected
- the watchlist demands manual review

Detectors live in `packages/browser-automation/src/detectors.ts` and use accessibility-first selectors (roles, labels, well-known ids) plus the mock store's `data-mock-*` hooks.

## The handoff panel

`formatHandoffPanel()` renders a concise panel with: **item name, price, quantity, retailer, URL, and the reason for the pause**, plus a reminder of what the agent will not do. The CLI's `--interactive` flag waits for you to type `done`; the default handler records the pause and moves on. A `human_action_required` notification is sent on the item's channels, and the pause is recorded in `user_approvals`.

## What happens after you act

If you report completion, the agent resumes **observation only**: it checks whether the page now shows an order confirmation (`detectOrderConfirmation`), takes a screenshot, and records the outcome (`human_completed` / `human_completed_unconfirmed`). This is structural, not behavioral: the checkout state machine has no edge from `NEEDS_HUMAN_ACTION` to any sensitive state (`ADD_TO_CART`, `ENTER_TEST_PAYMENT_FIXTURE`, `PLACE_ORDER`, …) — only to `CAPTURE_CONFIRMATION`, `SEND_NOTIFICATION` and `RECORD_RESULT`. The unit suite asserts exactly this.

If you skip, the attempt closes as `awaiting_human` and the cooldown applies before the item is retried.
