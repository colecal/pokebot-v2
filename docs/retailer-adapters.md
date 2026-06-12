# Retailer adapters

## Capability model

Every adapter declares a `RetailerCapabilities` record (`packages/retailer-adapters/src/capabilities.ts`):

```
retailer_id, display_name, base_url, kind (mock|owned|third_party|api),
allowed_modes,
search_supported, product_page_supported, availability_check_supported,
price_check_supported, add_to_cart_supported, checkout_supported,
payment_supported, final_purchase_supported,
captcha_detect_supported, captcha_solve_supported,
queue_detect_supported, queue_advance_supported,
official_api_supported,
requires_human_for_login, requires_human_for_captcha,
requires_human_for_payment, requires_human_for_final_purchase,
min_poll_interval_ms, max_poll_interval_ms,
rate_limit_policy { requests_per_minute, burst },
terms_review_status (approved|pending|restricted)
```

The policy engine maps every gated action to a flag (`ACTION_CAPABILITY_MAP`); an action without its flag is blocked (POL-002).

## Mandatory third-party defaults

`thirdPartyDefaults()` produces the only legal shape for real retailers:

- `checkout_supported / payment_supported / final_purchase_supported / captcha_solve_supported / queue_advance_supported / add_to_cart_supported`: **false**
- `requires_human_for_login / captcha / payment / final_purchase`: **true**
- `allowed_modes`: `['third_party_user_assisted']` only
- polite polling (≥ 60 s) and conservative rate limits

`AdapterRegistry.register()` calls `validateCapabilities()` and **throws** if a third-party adapter deviates from any of these. Even if registration were bypassed, POL-003 blocks sensitive actions for `kind: third_party` at evaluation time.

## Bundled adapters

- `mock_pokemall` — full-autonomy `StorefrontAdapter` against the local mock store.
- `pokemon_center`, `walmart`, `target`, `bestbuy`, `gamestop`, `amazon` — `ThirdPartyMonitorAdapter` (observation only; the class physically has no cart/checkout/captcha/queue methods).
- `approved_api` — capability record for API mode (no browser surface).
- `createOwnedStoreAdapter(config)` — `StorefrontAdapter` for your own store, gated by proof of control.

## Adding a new retailer adapter

1. **Third-party retailer:** instantiate `ThirdPartyMonitorAdapter` with `thirdPartyDefaults({ retailer_id, display_name, base_url })`, override only observation heuristics (`checkAvailability`, `checkPrice`) with retailer-specific accessible selectors. Set `terms_review_status` honestly — `restricted` limits the adapter to observation (POL-012).
2. **Owned store:** implement the cooperative DOM contract (stable ids: `#price[data-cents]`, `#availability[data-status]`, `#add-to-cart`, `form[data-mock-shipping]`, `form[data-mock-payment]`, `#place-order`, `[data-mock-confirmation]`) on your storefront and use `createOwnedStoreAdapter`; or subclass `StorefrontAdapter` and override selectors.
3. **Official API:** implement `CommerceApiProvider` (`getProduct`, `checkInventory`, `createOrder`) and pass it as `orchestrator.apiProvider`; declare granted scopes in the watchlist's `approved_api` block.
4. Register in `createRuntime()` (or your own wiring) — registration validates the declaration.
5. Add tests: capability validation (unit), and if autonomous, an e2e checkout against a mock of your store.
