import { StorefrontAdapter } from './storefront-adapter.js';
import type { RetailerCapabilities } from './capabilities.js';

export const MOCK_RETAILER_BASE_URL = process.env.MOCK_RETAILER_URL ?? 'http://127.0.0.1:4310';

/** Local mock retailer "PokéMall" — full autonomy in sandbox mode. */
export function createMockPokeMallAdapter(baseUrl: string = MOCK_RETAILER_BASE_URL): StorefrontAdapter {
  const caps: RetailerCapabilities = {
    retailer_id: 'mock_pokemall',
    display_name: 'PokéMall (local mock retailer)',
    base_url: baseUrl,
    kind: 'mock',
    allowed_modes: ['sandbox_autonomous', 'third_party_user_assisted'],
    search_supported: true,
    product_page_supported: true,
    availability_check_supported: true,
    price_check_supported: true,
    add_to_cart_supported: true,
    checkout_supported: true,
    payment_supported: true,
    final_purchase_supported: true,
    captcha_detect_supported: true,
    captcha_solve_supported: true, // mock captcha pages only (POL-021)
    queue_detect_supported: true,
    queue_advance_supported: true, // mock queue pages only (POL-021)
    official_api_supported: false,
    requires_human_for_login: false,
    requires_human_for_captcha: false,
    requires_human_for_payment: false,
    requires_human_for_final_purchase: false,
    min_poll_interval_ms: 100,
    max_poll_interval_ms: 60_000,
    rate_limit_policy: { requests_per_minute: 600, burst: 50 },
    terms_review_status: 'approved',
  };
  return new StorefrontAdapter(caps);
}

/**
 * Adapter record for approved_api_autonomous mode. There is no browser surface
 * at all: every operation is an api_call gated by granted scopes (POL-030).
 */
export function createApprovedApiAdapter(retailerId = 'approved_api', baseUrl = 'https://api.partner.example'): StorefrontAdapter {
  const caps: RetailerCapabilities = {
    retailer_id: retailerId,
    display_name: 'Approved Commerce API',
    base_url: baseUrl,
    kind: 'api',
    allowed_modes: ['approved_api_autonomous'],
    search_supported: false,
    product_page_supported: false,
    availability_check_supported: false,
    price_check_supported: false,
    add_to_cart_supported: false,
    checkout_supported: false,
    payment_supported: false,
    final_purchase_supported: false, // browser purchase: never; API purchase flows via orders:create scope
    captcha_detect_supported: false,
    captcha_solve_supported: false,
    queue_detect_supported: false,
    queue_advance_supported: false,
    official_api_supported: true,
    requires_human_for_login: false,
    requires_human_for_captcha: true,
    requires_human_for_payment: false,
    requires_human_for_final_purchase: false,
    min_poll_interval_ms: 1_000,
    max_poll_interval_ms: 300_000,
    rate_limit_policy: { requests_per_minute: 60, burst: 10 },
    terms_review_status: 'approved',
  };
  return new StorefrontAdapter(caps);
}

export interface OwnedStoreConfig {
  retailer_id: string;
  display_name: string;
  base_url: string;
  min_poll_interval_ms?: number;
}

/**
 * First-party store the operator owns. Requires proof of control + domain
 * allowlisting at policy-evaluation time (POL-020) — declaring an adapter is
 * not sufficient to act on it.
 */
export function createOwnedStoreAdapter(config: OwnedStoreConfig): StorefrontAdapter {
  const caps: RetailerCapabilities = {
    retailer_id: config.retailer_id,
    display_name: config.display_name,
    base_url: config.base_url,
    kind: 'owned',
    allowed_modes: ['owned_store_autonomous', 'sandbox_autonomous'],
    search_supported: true,
    product_page_supported: true,
    availability_check_supported: true,
    price_check_supported: true,
    add_to_cart_supported: true,
    checkout_supported: true,
    payment_supported: true,
    final_purchase_supported: true,
    captcha_detect_supported: true,
    captcha_solve_supported: true,
    queue_detect_supported: true,
    queue_advance_supported: true,
    official_api_supported: false,
    requires_human_for_login: false,
    requires_human_for_captcha: false,
    requires_human_for_payment: false,
    requires_human_for_final_purchase: false,
    min_poll_interval_ms: config.min_poll_interval_ms ?? 1_000,
    max_poll_interval_ms: 300_000,
    rate_limit_policy: { requests_per_minute: 120, burst: 20 },
    terms_review_status: 'approved',
  };
  return new StorefrontAdapter(caps);
}
