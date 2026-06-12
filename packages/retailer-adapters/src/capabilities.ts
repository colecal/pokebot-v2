import type { CapabilityView, OperatingMode } from '@pokebot/policy-engine';

export interface RateLimitPolicy {
  requests_per_minute: number;
  burst: number;
}

/** Full retailer capability declaration (superset of the policy engine's view). */
export interface RetailerCapabilities extends CapabilityView {
  display_name: string;
  rate_limit_policy: RateLimitPolicy;
}

/**
 * Mandatory safe defaults for real third-party retailers. Adapters may relax
 * observation-related flags but the registry refuses any third-party adapter
 * that tries to enable sensitive autonomy.
 */
export function thirdPartyDefaults(args: {
  retailer_id: string;
  display_name: string;
  base_url: string;
  min_poll_interval_ms?: number;
  rate_limit_policy?: RateLimitPolicy;
  terms_review_status?: RetailerCapabilities['terms_review_status'];
}): RetailerCapabilities {
  return {
    retailer_id: args.retailer_id,
    display_name: args.display_name,
    base_url: args.base_url,
    kind: 'third_party',
    allowed_modes: ['third_party_user_assisted'],
    search_supported: true,
    product_page_supported: true,
    availability_check_supported: true,
    price_check_supported: true,
    add_to_cart_supported: false,
    checkout_supported: false,
    payment_supported: false,
    final_purchase_supported: false,
    captcha_detect_supported: true,
    captcha_solve_supported: false,
    queue_detect_supported: true,
    queue_advance_supported: false,
    official_api_supported: false,
    requires_human_for_login: true,
    requires_human_for_captcha: true,
    requires_human_for_payment: true,
    requires_human_for_final_purchase: true,
    min_poll_interval_ms: args.min_poll_interval_ms ?? 60_000,
    max_poll_interval_ms: 3_600_000,
    rate_limit_policy: args.rate_limit_policy ?? { requests_per_minute: 1, burst: 2 },
    terms_review_status: args.terms_review_status ?? 'pending',
  };
}

/** Capabilities a third-party adapter must never enable. */
const THIRD_PARTY_LOCKED: ReadonlyArray<[keyof RetailerCapabilities, boolean]> = [
  ['checkout_supported', false],
  ['payment_supported', false],
  ['final_purchase_supported', false],
  ['captcha_solve_supported', false],
  ['queue_advance_supported', false],
  ['requires_human_for_login', true],
  ['requires_human_for_captcha', true],
  ['requires_human_for_payment', true],
  ['requires_human_for_final_purchase', true],
];

export function validateCapabilities(caps: RetailerCapabilities): string[] {
  const errors: string[] = [];
  if (caps.kind === 'third_party') {
    for (const [key, required] of THIRD_PARTY_LOCKED) {
      if (caps[key] !== required) {
        errors.push(`third-party adapter "${caps.retailer_id}" must declare ${String(key)}=${required}`);
      }
    }
    const badModes = caps.allowed_modes.filter((m: OperatingMode) => m !== 'third_party_user_assisted');
    if (badModes.length > 0) {
      errors.push(`third-party adapter "${caps.retailer_id}" may only allow third_party_user_assisted (got: ${badModes.join(', ')})`);
    }
  }
  if (caps.kind === 'owned') {
    const host = new URL(caps.base_url).hostname;
    if (host !== 'localhost' && host !== '127.0.0.1' && !caps.allowed_modes.includes('owned_store_autonomous')) {
      errors.push(`owned adapter "${caps.retailer_id}" should allow owned_store_autonomous`);
    }
  }
  if (caps.min_poll_interval_ms <= 0) errors.push(`adapter "${caps.retailer_id}" must set a positive min_poll_interval_ms`);
  return errors;
}
