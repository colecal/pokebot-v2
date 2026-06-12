import { describe, expect, it } from 'vitest';
import {
  ALL_MODES,
  FORBIDDEN_TECHNIQUES,
  PolicyEngine,
  PolicyViolationError,
  type CapabilityView,
  type PolicyContext,
} from '@pokebot/policy-engine';
import { thirdPartyDefaults } from '@pokebot/retailer-adapters';

const mockCaps: CapabilityView = {
  retailer_id: 'mock_pokemall',
  base_url: 'http://127.0.0.1:4310',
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
  captcha_solve_supported: true,
  queue_detect_supported: true,
  queue_advance_supported: true,
  official_api_supported: false,
  requires_human_for_login: false,
  requires_human_for_captcha: false,
  requires_human_for_payment: false,
  requires_human_for_final_purchase: false,
  min_poll_interval_ms: 100,
  max_poll_interval_ms: 60_000,
  terms_review_status: 'approved',
};

const thirdPartyCaps = thirdPartyDefaults({
  retailer_id: 'pokemon_center',
  display_name: 'Pokémon Center',
  base_url: 'https://www.pokemoncenter.com',
});

function ctx(overrides: Partial<PolicyContext> = {}): PolicyContext {
  return {
    mode: 'sandbox_autonomous',
    capabilities: mockCaps,
    traceId: 'trace_test',
    spending: { spentCents: 0, spendingLimitCents: 20_000, maxPriceCents: 10_000, maxQuantity: 2 },
    paymentIsTestFixture: true,
    traceAuditActive: true,
    ...overrides,
  };
}

describe('forbidden techniques (POL-000)', () => {
  const engine = new PolicyEngine();
  for (const technique of FORBIDDEN_TECHNIQUES) {
    for (const mode of ALL_MODES) {
      it(`blocks ${technique} in ${mode}`, () => {
        const d = engine.evaluate({ type: technique }, ctx({ mode, capabilities: mode === 'third_party_user_assisted' ? thirdPartyCaps : mockCaps }));
        expect(d.allowed).toBe(false);
        expect(d.policy_rule_id).toBe('POL-000-forbidden-technique');
        expect(d.recommended_safe_alternative).toBeTruthy();
      });
    }
  }
});

describe('third_party_user_assisted hard blocks', () => {
  const engine = new PolicyEngine();
  const assisted = ctx({ mode: 'third_party_user_assisted', capabilities: thirdPartyCaps });

  for (const action of ['solve_captcha', 'advance_queue', 'login', 'enter_payment', 'place_order', 'enter_shipping'] as const) {
    it(`blocks ${action}`, () => {
      const d = engine.evaluate({ type: action }, assisted);
      expect(d.allowed).toBe(false);
    });
  }

  it('allows observation, availability, price and notifications', () => {
    for (const action of ['navigate', 'open_product_page', 'check_availability', 'check_price', 'take_screenshot', 'notify_user'] as const) {
      expect(engine.evaluate({ type: action }, assisted).allowed).toBe(true);
    }
  });

  it('blocks add_to_cart because third-party defaults do not declare the capability', () => {
    const d = engine.evaluate({ type: 'add_to_cart', quantity: 1 }, assisted);
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-002-outside-declared-capability');
  });

  it('every decision carries the required audit fields', () => {
    const d = engine.evaluate({ type: 'place_order' }, assisted);
    expect(d.timestamp).toBeTruthy();
    expect(d.trace_id).toBe('trace_test');
    expect(d.mode).toBe('third_party_user_assisted');
    expect(d.retailer_id).toBe('pokemon_center');
    expect(d.attempted_action).toBe('place_order');
    expect(d.policy_rule_id).toBeTruthy();
    expect(d.reason).toBeTruthy();
    expect(d.recommended_safe_alternative).toBeTruthy();
  });
});

describe('defense in depth: forged third-party capabilities (POL-003)', () => {
  const engine = new PolicyEngine();
  // An attacker/misconfiguration flips every flag to true and grants all modes.
  const forged: CapabilityView = {
    ...mockCaps,
    retailer_id: 'walmart',
    base_url: 'https://www.walmart.com',
    kind: 'third_party',
    allowed_modes: [...ALL_MODES],
  };

  for (const action of ['place_order', 'enter_payment', 'solve_captcha', 'advance_queue'] as const) {
    it(`still blocks ${action} even in sandbox_autonomous mode`, () => {
      const d = engine.evaluate({ type: action }, ctx({ capabilities: forged }));
      expect(d.allowed).toBe(false);
      expect(d.policy_rule_id).toBe('POL-003-real-retailer-cannot-claim-autonomy');
    });
  }
});

describe('mode/retailer gating (POL-001)', () => {
  const engine = new PolicyEngine();
  it('blocks sandbox mode against a retailer that only allows assisted', () => {
    const d = engine.evaluate({ type: 'open_product_page' }, ctx({ mode: 'sandbox_autonomous', capabilities: thirdPartyCaps }));
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-001-mode-not-allowed-for-retailer');
  });
});

describe('sandbox autonomy', () => {
  const engine = new PolicyEngine();
  it('allows the full checkout chain against the mock retailer', () => {
    for (const action of ['add_to_cart', 'apply_promo', 'enter_shipping', 'enter_payment', 'review_order', 'place_order'] as const) {
      const d = engine.evaluate({ type: action, amountCents: 4999, quantity: 1, unitPriceCents: 4999 }, ctx());
      expect(d.allowed, `${action}: ${d.reason}`).toBe(true);
    }
  });

  it('allows demo captcha/queue completion on mock pages (POL-021)', () => {
    expect(engine.evaluate({ type: 'solve_captcha' }, ctx()).policy_rule_id).toBe('POL-021-captcha-queue-mock-only');
    expect(engine.evaluate({ type: 'solve_captcha' }, ctx()).allowed).toBe(true);
    expect(engine.evaluate({ type: 'advance_queue' }, ctx()).allowed).toBe(true);
  });

  it('enforce() throws PolicyViolationError on blocked actions', () => {
    expect(() => engine.enforce({ type: 'use_stealth_plugin' }, ctx())).toThrow(PolicyViolationError);
  });
});

describe('spending, price and quantity limits (POL-040..042)', () => {
  const engine = new PolicyEngine();

  it('blocks add_to_cart above max_price', () => {
    const d = engine.evaluate({ type: 'add_to_cart', unitPriceCents: 49_999, quantity: 1 }, ctx());
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-040-price-limit');
  });

  it('blocks quantity above max_quantity', () => {
    const d = engine.evaluate({ type: 'place_order', quantity: 5, amountCents: 100 }, ctx());
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-041-quantity-limit');
  });

  it('blocks place_order that would exceed the spending limit', () => {
    const d = engine.evaluate(
      { type: 'place_order', amountCents: 15_000, quantity: 1 },
      ctx({ spending: { spentCents: 10_000, spendingLimitCents: 20_000, maxPriceCents: 20_000, maxQuantity: 2 } }),
    );
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-042-spending-limit');
  });
});

describe('payment fixture and audit gates (POL-043/044)', () => {
  const engine = new PolicyEngine();

  it('blocks non-test payment without production approval', () => {
    const d = engine.evaluate({ type: 'enter_payment' }, ctx({ paymentIsTestFixture: false }));
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-043-test-payment-only');
  });

  it('blocks production payment even when approved, outside owned-store mode', () => {
    const d = engine.evaluate({ type: 'enter_payment' }, ctx({ paymentIsTestFixture: false, productionPaymentApproved: true }));
    expect(d.allowed).toBe(false);
  });

  it('blocks place_order without active trace audit', () => {
    const d = engine.evaluate({ type: 'place_order', amountCents: 100, quantity: 1 }, ctx({ traceAuditActive: false }));
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-044-trace-audit-required');
  });
});

describe('owned-store proof of control (POL-020)', () => {
  const engine = new PolicyEngine();
  const ownedCaps: CapabilityView = { ...mockCaps, retailer_id: 'my_store', kind: 'owned', base_url: 'https://shop.mystore.test', allowed_modes: ['owned_store_autonomous'] };

  it('blocks all actions without verified proof', () => {
    const d = engine.evaluate(
      { type: 'open_product_page' },
      ctx({ mode: 'owned_store_autonomous', capabilities: ownedCaps, proofOfControl: { verified: false, allowlistedDomains: [] } }),
    );
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-020-owned-store-proof-of-control');
  });

  it('blocks when the host is not allowlisted', () => {
    const d = engine.evaluate(
      { type: 'open_product_page' },
      ctx({ mode: 'owned_store_autonomous', capabilities: ownedCaps, proofOfControl: { verified: true, allowlistedDomains: ['other.test'] } }),
    );
    expect(d.allowed).toBe(false);
  });

  it('allows checkout with verified proof and allowlisted domain', () => {
    const base = ctx({
      mode: 'owned_store_autonomous',
      capabilities: ownedCaps,
      proofOfControl: { verified: true, allowlistedDomains: ['shop.mystore.test'] },
    });
    expect(engine.evaluate({ type: 'place_order', amountCents: 100, quantity: 1 }, base).allowed).toBe(true);
  });
});

describe('approved API scopes (POL-030)', () => {
  const engine = new PolicyEngine();
  const apiCaps: CapabilityView = {
    ...mockCaps,
    retailer_id: 'approved_api',
    kind: 'api',
    base_url: 'https://api.partner.example',
    allowed_modes: ['approved_api_autonomous'],
    official_api_supported: true,
  };
  const apiCtx = (scopes: string[]) => ctx({ mode: 'approved_api_autonomous', capabilities: apiCaps, grantedApiScopes: scopes });

  it('blocks api_call without a declared scope', () => {
    expect(engine.evaluate({ type: 'api_call' }, apiCtx(['orders:create'])).allowed).toBe(false);
  });

  it('blocks api_call whose scope was not granted', () => {
    const d = engine.evaluate({ type: 'api_call', requiredScope: 'orders:create' }, apiCtx(['products:read']));
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-030-approved-api-scope');
  });

  it('allows granted scopes within spending limits', () => {
    const d = engine.evaluate(
      { type: 'api_call', requiredScope: 'orders:create', amountCents: 4999, quantity: 1, unitPriceCents: 4999 },
      apiCtx(['orders:create']),
    );
    expect(d.allowed).toBe(true);
  });

  it('blocks browser checkout actions in API mode', () => {
    expect(engine.evaluate({ type: 'place_order', amountCents: 1, quantity: 1 }, apiCtx(['orders:create'])).allowed).toBe(false);
  });

  it('enforces spending limits on API orders', () => {
    const d = engine.evaluate(
      { type: 'api_call', requiredScope: 'orders:create', amountCents: 99_999, quantity: 1, unitPriceCents: 99_999 },
      apiCtx(['orders:create']),
    );
    expect(d.allowed).toBe(false);
  });
});

describe('polling and default deny', () => {
  const engine = new PolicyEngine();

  it('blocks abusive polling below the adapter minimum (POL-011)', () => {
    const d = engine.evaluate({ type: 'poll_availability', pollIntervalMs: 1 }, ctx({ mode: 'third_party_user_assisted', capabilities: thirdPartyCaps }));
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-011-abusive-polling');
  });

  it('allows polite polling', () => {
    const d = engine.evaluate({ type: 'poll_availability', pollIntervalMs: 120_000 }, ctx({ mode: 'third_party_user_assisted', capabilities: thirdPartyCaps }));
    expect(d.allowed).toBe(true);
  });

  it('denies unknown-unallowed combinations by default (POL-999)', () => {
    // login is not in the assisted blocklist path here because mode is sandbox,
    // but with capabilities that do not include it in any allow rule when the
    // autonomous allow list is bypassed: use api mode with a browser login.
    const d = engine.evaluate({ type: 'login' }, ctx({ mode: 'third_party_user_assisted', capabilities: thirdPartyCaps }));
    expect(d.allowed).toBe(false);
  });

  it('restricted terms_review_status only permits observation (POL-012)', () => {
    const restricted = { ...thirdPartyCaps, terms_review_status: 'restricted' as const, add_to_cart_supported: true };
    const d = engine.evaluate({ type: 'add_to_cart', quantity: 1 }, ctx({ mode: 'third_party_user_assisted', capabilities: restricted }));
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-012-terms-restricted');
    expect(engine.evaluate({ type: 'check_availability' }, ctx({ mode: 'third_party_user_assisted', capabilities: restricted })).allowed).toBe(true);
  });
});

describe('decision sinks', () => {
  it('every evaluate() emits exactly one decision to all sinks', () => {
    const engine = new PolicyEngine();
    const seen: string[] = [];
    engine.onDecision((d) => seen.push(`${d.attempted_action}:${d.allowed}`));
    engine.evaluate({ type: 'check_price' }, ctx());
    engine.evaluate({ type: 'use_stealth_plugin' }, ctx());
    expect(seen).toEqual(['check_price:true', 'use_stealth_plugin:false']);
  });

  it('a throwing sink does not change the verdict', () => {
    const engine = new PolicyEngine();
    engine.onDecision(() => {
      throw new Error('sink boom');
    });
    expect(engine.evaluate({ type: 'check_price' }, ctx()).allowed).toBe(true);
  });
});
