/**
 * Core policy domain types. Every other package depends on these.
 *
 * The policy engine is a HARD enforcement layer: no browser or API action
 * may execute unless `PolicyEngine.evaluate()` returns `allowed: true`.
 */

/** Operating modes, in decreasing order of granted autonomy. */
export type OperatingMode =
  | 'sandbox_autonomous'
  | 'owned_store_autonomous'
  | 'approved_api_autonomous'
  | 'third_party_user_assisted';

export const ALL_MODES: readonly OperatingMode[] = [
  'sandbox_autonomous',
  'owned_store_autonomous',
  'approved_api_autonomous',
  'third_party_user_assisted',
];

/** Modes in which autonomous checkout/purchase is even theoretically possible. */
export const AUTONOMOUS_MODES: readonly OperatingMode[] = [
  'sandbox_autonomous',
  'owned_store_autonomous',
  'approved_api_autonomous',
];

/**
 * Exhaustive taxonomy of actions the agent can propose.
 *
 * Actions in `FORBIDDEN_TECHNIQUES` are blocked in EVERY mode: this framework
 * never needs them, including in sandboxes, because sandboxes are cooperative
 * environments with nothing to evade.
 */
export type ActionType =
  // Read-only / observational
  | 'navigate'
  | 'search_product'
  | 'open_product_page'
  | 'check_availability'
  | 'check_price'
  | 'poll_availability'
  | 'take_screenshot'
  | 'observe_page'
  | 'notify_user'
  // Cart & checkout
  | 'add_to_cart'
  | 'review_cart'
  | 'apply_promo'
  | 'enter_shipping'
  | 'enter_payment'
  | 'review_order'
  | 'place_order'
  // Sensitive interactive steps
  | 'login'
  | 'solve_captcha'
  | 'advance_queue'
  // Official commerce API calls (approved_api_autonomous)
  | 'api_call'
  // Techniques that are forbidden everywhere
  | 'outsource_captcha'
  | 'bypass_queue'
  | 'use_stealth_plugin'
  | 'spoof_fingerprint'
  | 'rotate_proxy_for_evasion'
  | 'create_account_automated'
  | 'multi_account_purchase'
  | 'circumvent_purchase_limit'
  | 'scrape_unauthorized';

/** Techniques this framework refuses to perform in any mode, ever. */
export const FORBIDDEN_TECHNIQUES: readonly ActionType[] = [
  'outsource_captcha',
  'bypass_queue',
  'use_stealth_plugin',
  'spoof_fingerprint',
  'rotate_proxy_for_evasion',
  'create_account_automated',
  'multi_account_purchase',
  'circumvent_purchase_limit',
  'scrape_unauthorized',
];

/** Sensitive actions that require explicit authorization in some mode. */
export const SENSITIVE_ACTIONS: readonly ActionType[] = [
  'solve_captcha',
  'advance_queue',
  'login',
  'enter_payment',
  'place_order',
];

export interface ProposedAction {
  type: ActionType;
  /** Free-form details: selector, URL, API scope, promo code, etc. */
  detail?: Record<string, unknown>;
  /** For api_call: the scope this call requires, e.g. "orders:create". */
  requiredScope?: string;
  /** For poll_availability: requested poll interval in ms. */
  pollIntervalMs?: number;
  /** For place_order / enter_payment: monetary amount in cents. */
  amountCents?: number;
  /** For add_to_cart / place_order: quantity of items. */
  quantity?: number;
  /** Unit price in cents, when known. */
  unitPriceCents?: number;
}

/** Subset of retailer capabilities the policy engine needs. Full model lives in @pokebot/retailer-adapters. */
export interface CapabilityView {
  retailer_id: string;
  base_url: string;
  allowed_modes: OperatingMode[];
  search_supported: boolean;
  product_page_supported: boolean;
  availability_check_supported: boolean;
  price_check_supported: boolean;
  add_to_cart_supported: boolean;
  checkout_supported: boolean;
  payment_supported: boolean;
  final_purchase_supported: boolean;
  captcha_detect_supported: boolean;
  captcha_solve_supported: boolean;
  queue_detect_supported: boolean;
  queue_advance_supported: boolean;
  official_api_supported: boolean;
  requires_human_for_login: boolean;
  requires_human_for_captcha: boolean;
  requires_human_for_payment: boolean;
  requires_human_for_final_purchase: boolean;
  min_poll_interval_ms: number;
  max_poll_interval_ms: number;
  /** 'mock' = local mock retailer; 'owned' = first-party store; 'third_party' = real external retailer; 'api' = official commerce API. */
  kind: 'mock' | 'owned' | 'third_party' | 'api';
  terms_review_status: 'approved' | 'pending' | 'restricted';
}

export interface SpendingState {
  /** Total spent so far in this run/window, in cents. */
  spentCents: number;
  /** Hard ceiling for the watchlist item, in cents. */
  spendingLimitCents: number;
  /** Per-item price ceiling, in cents. */
  maxPriceCents: number;
  /** Maximum quantity per attempt. */
  maxQuantity: number;
}

export interface ProofOfControl {
  /** True only when the configured proof (env token / signed config) has been verified. */
  verified: boolean;
  method?: 'env_token' | 'signed_config' | 'admin_token';
  /** Domains the operator has proven control over. */
  allowlistedDomains: string[];
}

export interface PolicyContext {
  mode: OperatingMode;
  capabilities: CapabilityView;
  traceId: string;
  spending?: SpendingState;
  proofOfControl?: ProofOfControl;
  /** Scopes granted by the official API credentials (approved_api_autonomous only). */
  grantedApiScopes?: string[];
  /** True only when test/fixture payment credentials are in use. */
  paymentIsTestFixture?: boolean;
  /** Explicit opt-in for production payment in owned-store mode. */
  productionPaymentApproved?: boolean;
  /** True while structured audit logging of decisions is active. */
  traceAuditActive?: boolean;
}

export interface PolicyDecision {
  timestamp: string;
  trace_id: string;
  mode: OperatingMode;
  retailer_id: string;
  attempted_action: ActionType;
  allowed: boolean;
  policy_rule_id: string;
  reason: string;
  recommended_safe_alternative?: string;
  detail?: Record<string, unknown>;
}

/** Sink invoked for EVERY decision (allow and block). Wired to logs + SQLite. */
export type DecisionSink = (decision: PolicyDecision) => void;

export interface PolicyRule {
  id: string;
  description: string;
  /**
   * Returns null when the rule does not apply; otherwise a verdict.
   * Rules are evaluated in order; the first non-null verdict wins.
   */
  evaluate(
    action: ProposedAction,
    ctx: PolicyContext,
  ): { allowed: boolean; reason: string; safeAlternative?: string } | null;
}
