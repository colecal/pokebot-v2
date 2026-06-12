import {
  type ActionType,
  type CapabilityView,
  type PolicyRule,
  FORBIDDEN_TECHNIQUES,
} from './types.js';

/** Maps each gated action to the capability flag an adapter must declare. */
export const ACTION_CAPABILITY_MAP: Partial<Record<ActionType, keyof CapabilityView>> = {
  search_product: 'search_supported',
  open_product_page: 'product_page_supported',
  check_availability: 'availability_check_supported',
  poll_availability: 'availability_check_supported',
  check_price: 'price_check_supported',
  add_to_cart: 'add_to_cart_supported',
  review_cart: 'checkout_supported',
  apply_promo: 'checkout_supported',
  enter_shipping: 'checkout_supported',
  review_order: 'checkout_supported',
  enter_payment: 'payment_supported',
  place_order: 'final_purchase_supported',
  solve_captcha: 'captcha_solve_supported',
  advance_queue: 'queue_advance_supported',
  api_call: 'official_api_supported',
};

/** Actions blocked outright in third_party_user_assisted mode; humans do these. */
const ASSISTED_MODE_BLOCKED: readonly ActionType[] = [
  'solve_captcha',
  'advance_queue',
  'login',
  'apply_promo',
  'enter_shipping',
  'enter_payment',
  'review_order',
  'place_order',
];

/** Always-safe observational actions. */
const OBSERVATIONAL: readonly ActionType[] = [
  'navigate',
  'search_product',
  'open_product_page',
  'check_availability',
  'check_price',
  'take_screenshot',
  'observe_page',
  'notify_user',
  'review_cart',
];

/**
 * Ordered rule set. First non-null verdict wins; the engine default-denies
 * anything no rule explicitly allows.
 */
export const POLICY_RULES: PolicyRule[] = [
  {
    id: 'POL-000-forbidden-technique',
    description:
      'Stealth plugins, fingerprint spoofing, evasion proxies, CAPTCHA outsourcing, queue bypassing, automated account creation, multi-account purchasing, purchase-limit circumvention and unauthorized scraping are blocked in every mode. Cooperative environments (sandboxes, owned stores, official APIs) never require them.',
    evaluate(action) {
      if (FORBIDDEN_TECHNIQUES.includes(action.type)) {
        return {
          allowed: false,
          reason: `Technique "${action.type}" is forbidden in all modes; this framework does not implement anti-bot evasion.`,
          safeAlternative:
            'Use sandbox/owned-store mode with mock pages, an official commerce API, or hand off to a human.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-001-mode-not-allowed-for-retailer',
    description: 'The current operating mode must be in the adapter’s allowed_modes.',
    evaluate(_action, ctx) {
      if (!ctx.capabilities.allowed_modes.includes(ctx.mode)) {
        return {
          allowed: false,
          reason: `Retailer "${ctx.capabilities.retailer_id}" does not permit mode "${ctx.mode}" (allowed: ${ctx.capabilities.allowed_modes.join(', ')}).`,
          safeAlternative: `Re-run in one of: ${ctx.capabilities.allowed_modes.join(', ')}.`,
        };
      }
      return null;
    },
  },
  {
    id: 'POL-002-outside-declared-capability',
    description: 'Actions outside the adapter’s declared capabilities are blocked.',
    evaluate(action, ctx) {
      const flag = ACTION_CAPABILITY_MAP[action.type];
      if (flag && ctx.capabilities[flag] !== true) {
        return {
          allowed: false,
          reason: `Adapter "${ctx.capabilities.retailer_id}" does not declare capability "${String(flag)}" required for action "${action.type}".`,
          safeAlternative: 'Use an adapter that declares this capability, or hand off to a human.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-003-real-retailer-cannot-claim-autonomy',
    description:
      'Defense in depth: a third-party retailer adapter can never perform sensitive checkout actions even if its capability flags were (mis)configured to claim support.',
    evaluate(action, ctx) {
      const sensitive: ActionType[] = [
        'solve_captcha',
        'advance_queue',
        'enter_payment',
        'place_order',
      ];
      if (ctx.capabilities.kind === 'third_party' && sensitive.includes(action.type)) {
        return {
          allowed: false,
          reason: `Action "${action.type}" is never automated against third-party retailers, regardless of capability flags or mode.`,
          safeAlternative: 'Pause and hand off to a human (NEEDS_HUMAN_ACTION).',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-010-assisted-mode-human-required',
    description:
      'In third_party_user_assisted mode, CAPTCHA, queue, login, checkout, payment and final purchase require a human.',
    evaluate(action, ctx) {
      if (ctx.mode === 'third_party_user_assisted' && ASSISTED_MODE_BLOCKED.includes(action.type)) {
        return {
          allowed: false,
          reason: `Action "${action.type}" requires manual human action in third_party_user_assisted mode.`,
          safeAlternative:
            'Pause, show the human handoff panel with item/price/retailer/URL, and resume observation after the human completes the step.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-011-abusive-polling',
    description: 'Polling faster than the adapter’s min_poll_interval_ms is abusive and blocked.',
    evaluate(action, ctx) {
      if (action.type === 'poll_availability') {
        const interval = action.pollIntervalMs ?? 0;
        if (interval < ctx.capabilities.min_poll_interval_ms) {
          return {
            allowed: false,
            reason: `Requested poll interval ${interval}ms is below the retailer minimum of ${ctx.capabilities.min_poll_interval_ms}ms.`,
            safeAlternative: `Poll no faster than every ${ctx.capabilities.min_poll_interval_ms}ms.`,
          };
        }
      }
      return null;
    },
  },
  {
    id: 'POL-012-terms-restricted',
    description: 'Retailers whose terms review concluded "restricted" only permit observational actions.',
    evaluate(action, ctx) {
      if (
        ctx.capabilities.terms_review_status === 'restricted' &&
        !OBSERVATIONAL.includes(action.type) &&
        action.type !== 'poll_availability'
      ) {
        return {
          allowed: false,
          reason: `Retailer "${ctx.capabilities.retailer_id}" terms review status is "restricted"; only observation and notification are permitted.`,
          safeAlternative: 'Notify the user and let them act manually.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-020-owned-store-proof-of-control',
    description:
      'owned_store_autonomous requires verified proof of control and the retailer host on the operator’s domain allowlist.',
    evaluate(_action, ctx) {
      if (ctx.mode !== 'owned_store_autonomous') return null;
      const poc = ctx.proofOfControl;
      if (!poc?.verified) {
        return {
          allowed: false,
          reason: 'Proof of control (env token / signed config / admin token) is not verified.',
          safeAlternative: 'Set POKEBOT_OWNED_STORE_TOKEN to match the signed config, or use sandbox mode.',
        };
      }
      const host = new URL(ctx.capabilities.base_url).hostname;
      if (!poc.allowlistedDomains.includes(host)) {
        return {
          allowed: false,
          reason: `Host "${host}" is not on the owned-domain allowlist (${poc.allowlistedDomains.join(', ') || 'empty'}).`,
          safeAlternative: 'Add the domain to owned_domains in config and re-verify proof of control.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-021-captcha-queue-mock-only',
    description:
      'Autonomous CAPTCHA/queue completion is a demo capability for mock pages in sandbox/owned modes only.',
    evaluate(action, ctx) {
      if (action.type !== 'solve_captcha' && action.type !== 'advance_queue') return null;
      const autonomousLocal = ctx.mode === 'sandbox_autonomous' || ctx.mode === 'owned_store_autonomous';
      const cooperative = ctx.capabilities.kind === 'mock' || ctx.capabilities.kind === 'owned';
      if (autonomousLocal && cooperative) {
        return {
          allowed: true,
          reason: `Demo ${action.type === 'solve_captcha' ? 'CAPTCHA' : 'queue'} completion permitted against ${ctx.capabilities.kind} pages in ${ctx.mode}.`,
        };
      }
      return {
        allowed: false,
        reason: `"${action.type}" is only permitted against mock/owned cooperative pages in sandbox or owned-store mode.`,
        safeAlternative: 'Pause and hand off to a human.',
      };
    },
  },
  {
    id: 'POL-030-approved-api-scope',
    description:
      'In approved_api_autonomous mode, every API call must carry a scope granted by the API credentials.',
    evaluate(action, ctx) {
      if (ctx.mode !== 'approved_api_autonomous') return null;
      if (action.type === 'api_call') {
        const scope = action.requiredScope;
        if (!scope) {
          return { allowed: false, reason: 'API call did not declare a required scope.', safeAlternative: 'Declare requiredScope on the proposed action.' };
        }
        if (!ctx.grantedApiScopes?.includes(scope)) {
          return {
            allowed: false,
            reason: `Scope "${scope}" is not granted by the configured API credentials (granted: ${ctx.grantedApiScopes?.join(', ') || 'none'}).`,
            safeAlternative: 'Request the scope from the retailer partner program, or omit this step.',
          };
        }
        return null; // scope OK; fall through to spending-limit rules and final allow
      }
      // Browser-side sensitive steps make no sense in API mode.
      const browserSensitive: ActionType[] = ['enter_payment', 'place_order', 'solve_captcha', 'advance_queue', 'login'];
      if (browserSensitive.includes(action.type)) {
        return {
          allowed: false,
          reason: `Browser action "${action.type}" is not permitted in approved_api_autonomous mode; purchases flow through the official API.`,
          safeAlternative: 'Use api_call with an appropriate granted scope.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-040-price-limit',
    description: 'Unit price must not exceed the watchlist max_price.',
    evaluate(action, ctx) {
      const priced: ActionType[] = ['add_to_cart', 'place_order', 'enter_payment', 'api_call'];
      if (!priced.includes(action.type) || !ctx.spending) return null;
      const unit = action.unitPriceCents;
      if (unit !== undefined && unit > ctx.spending.maxPriceCents) {
        return {
          allowed: false,
          reason: `Unit price ${unit}¢ exceeds watchlist max_price ${ctx.spending.maxPriceCents}¢.`,
          safeAlternative: 'Wait for a price drop or raise max_price in the watchlist.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-041-quantity-limit',
    description: 'Quantity must not exceed the watchlist max_quantity.',
    evaluate(action, ctx) {
      const qtyActions: ActionType[] = ['add_to_cart', 'place_order', 'api_call'];
      if (!qtyActions.includes(action.type) || !ctx.spending) return null;
      if (action.quantity !== undefined && action.quantity > ctx.spending.maxQuantity) {
        return {
          allowed: false,
          reason: `Quantity ${action.quantity} exceeds watchlist max_quantity ${ctx.spending.maxQuantity}.`,
          safeAlternative: `Reduce quantity to at most ${ctx.spending.maxQuantity}.`,
        };
      }
      return null;
    },
  },
  {
    id: 'POL-042-spending-limit',
    description: 'Order total must not push cumulative spend past the spending limit.',
    evaluate(action, ctx) {
      const spendActions: ActionType[] = ['place_order', 'enter_payment', 'api_call'];
      if (!spendActions.includes(action.type) || !ctx.spending) return null;
      const amount = action.amountCents ?? 0;
      if (ctx.spending.spentCents + amount > ctx.spending.spendingLimitCents) {
        return {
          allowed: false,
          reason: `Order amount ${amount}¢ would exceed spending limit (spent ${ctx.spending.spentCents}¢ of ${ctx.spending.spendingLimitCents}¢).`,
          safeAlternative: 'Raise spending_limit in the watchlist or wait for the window to reset.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-043-test-payment-only',
    description:
      'Payment must use test fixtures unless production payment is explicitly approved in owned-store mode.',
    evaluate(action, ctx) {
      if (action.type !== 'enter_payment' && action.type !== 'place_order') return null;
      if (ctx.paymentIsTestFixture) return null;
      const productionOk =
        ctx.mode === 'owned_store_autonomous' && ctx.productionPaymentApproved === true;
      if (!productionOk) {
        return {
          allowed: false,
          reason:
            'Non-test payment credentials require explicit production payment approval, which is only honored in owned_store_autonomous mode.',
          safeAlternative: 'Use @pokebot/payment-fixtures test cards, or set production_payment_approved with proof of control.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-044-trace-audit-required',
    description: 'Final order placement requires an active trace audit.',
    evaluate(action, ctx) {
      if (action.type === 'place_order' && ctx.traceAuditActive !== true) {
        return {
          allowed: false,
          reason: 'place_order requires active structured audit logging (traceAuditActive).',
          safeAlternative: 'Run under the orchestrator, which always enables trace auditing.',
        };
      }
      return null;
    },
  },
  {
    id: 'POL-100-autonomous-mode-allow',
    description:
      'In sandbox/owned/approved-API modes, capability-checked cart, checkout and purchase actions are permitted once all blocking rules above have passed.',
    evaluate(action, ctx) {
      const autonomous =
        ctx.mode === 'sandbox_autonomous' ||
        ctx.mode === 'owned_store_autonomous' ||
        ctx.mode === 'approved_api_autonomous';
      const allowedHere: ActionType[] = [
        'add_to_cart',
        'apply_promo',
        'enter_shipping',
        'enter_payment',
        'review_order',
        'place_order',
        'login',
        'api_call',
        'poll_availability',
      ];
      if (autonomous && allowedHere.includes(action.type)) {
        return { allowed: true, reason: `Action "${action.type}" permitted in ${ctx.mode} after capability, proof-of-control and limit checks.` };
      }
      return null;
    },
  },
  {
    id: 'POL-101-observational-allow',
    description: 'Observation, search, availability/price checks, screenshots and notifications are allowed in all modes.',
    evaluate(action, ctx) {
      if (OBSERVATIONAL.includes(action.type)) {
        return { allowed: true, reason: `Observational action "${action.type}" permitted in ${ctx.mode}.` };
      }
      if (action.type === 'poll_availability') {
        return { allowed: true, reason: 'Polling permitted within the adapter’s rate limits.' };
      }
      return null;
    },
  },
];

/** Final fallback: anything not explicitly allowed is denied. */
export const DEFAULT_DENY_RULE_ID = 'POL-999-default-deny';
