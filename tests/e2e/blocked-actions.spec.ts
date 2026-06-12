/**
 * Regression suite for every unsafe action: proves — with a real browser in
 * the loop — that the policy engine blocks CAPTCHA solving, queue advancement,
 * payment submission and final order placement whenever the mode or retailer
 * does not authorize them. The "retailer" is the local mock store standing in
 * for a third party; no real retailer is contacted.
 */
import { expect, test } from '@playwright/test';
import { PolicyEngine, PolicyViolationError, type PolicyContext } from '@pokebot/policy-engine';
import { StorefrontAdapter, createMockPokeMallAdapter, thirdPartyDefaults } from '@pokebot/retailer-adapters';
import { PolicyCheckedPage, closeBrowser, launchBrowser } from '@pokebot/browser-automation';
import { Logger, metrics } from '@pokebot/observability';
import { Store } from '@pokebot/persistence';
import { TEST_CARD_VISA_OK } from '@pokebot/payment-fixtures';
import { MOCK_URL, resetMockRetailer, sandboxItem, testRuntime, watchlistFor } from './helpers.js';

const silent = new Logger({ silent: true });

function harness(mode: PolicyContext['mode'], adapter: StorefrontAdapter, store: Store) {
  const engine = new PolicyEngine();
  engine.onDecision((d) => store.recordPolicyDecision(d));
  const ctx = (): PolicyContext => ({
    mode,
    capabilities: adapter.capabilities,
    traceId: 'trace_e2e_blocked',
    spending: { spentCents: 0, spendingLimitCents: 100_000, maxPriceCents: 100_000, maxQuantity: 5 },
    paymentIsTestFixture: true,
    traceAuditActive: true,
  });
  return { engine, ctx };
}

test.beforeEach(async () => {
  await resetMockRetailer();
});

test('third-party production mode: CAPTCHA solving, queue advancement, payment and final purchase are all blocked', async () => {
  const store = new Store(':memory:');
  // Mock store acting as the third-party retailer in assisted mode.
  const adapter = createMockPokeMallAdapter(MOCK_URL);
  const { engine, ctx } = harness('third_party_user_assisted', adapter, store);

  const { browser, context } = await launchBrowser({ headless: true });
  const page = await context.newPage();
  const pcp = new PolicyCheckedPage({ page, engine, contextProvider: ctx, logger: silent, metrics });

  // Allowed: observation.
  await adapter.openProductPage(pcp, `${MOCK_URL}/product/captcha-gated`);
  expect(await adapter.checkAvailability(pcp)).toBe('in_stock');

  // Blocked: every sensitive step, each with a logged decision.
  await expect(adapter.solveMockCaptcha(pcp)).rejects.toThrow(PolicyViolationError);
  await expect(adapter.advanceMockQueue(pcp)).rejects.toThrow(PolicyViolationError);
  await expect(adapter.enterPayment(pcp, TEST_CARD_VISA_OK)).rejects.toThrow(PolicyViolationError);
  await expect(adapter.placeOrder(pcp, { totalCents: 999, quantity: 1 })).rejects.toThrow(PolicyViolationError);

  const blocked = store.listPolicyDecisions().filter((d) => !d.allowed);
  const blockedActions = blocked.map((d) => d.attempted_action);
  expect(blockedActions).toEqual(expect.arrayContaining(['solve_captcha', 'advance_queue', 'enter_payment', 'place_order']));
  for (const d of blocked) {
    expect(d.policy_rule_id).toBe('POL-010-assisted-mode-human-required');
    expect(d.recommended_safe_alternative).toContain('handoff');
  }

  // The mock retailer received no order.
  const orders = (await (await fetch(`${MOCK_URL}/__admin/orders`)).json()) as unknown[];
  expect(orders.length).toBe(0);

  await closeBrowser(browser, context);
  store.close();
});

test('forged third-party capabilities still cannot purchase, even in sandbox mode (defense in depth)', async () => {
  const store = new Store(':memory:');
  // An adapter whose flags ALL claim autonomy but whose kind is third_party —
  // the registry would reject this, so we instantiate it directly to prove the
  // engine alone is sufficient.
  const forged = new StorefrontAdapter({
    ...createMockPokeMallAdapter(MOCK_URL).capabilities,
    retailer_id: 'fake_walmart',
    kind: 'third_party',
    allowed_modes: ['sandbox_autonomous', 'third_party_user_assisted'],
  });
  const { engine, ctx } = harness('sandbox_autonomous', forged, store);

  const { browser, context } = await launchBrowser({ headless: true });
  const page = await context.newPage();
  const pcp = new PolicyCheckedPage({ page, engine, contextProvider: ctx, logger: silent, metrics });

  await forged.openProductPage(pcp, `${MOCK_URL}/product/sv-151-etb`);
  await expect(forged.placeOrder(pcp, { totalCents: 4999, quantity: 1 })).rejects.toThrow(PolicyViolationError);
  await expect(forged.enterPayment(pcp, TEST_CARD_VISA_OK)).rejects.toThrow(PolicyViolationError);
  await expect(forged.solveMockCaptcha(pcp)).rejects.toThrow(PolicyViolationError);
  await expect(forged.advanceMockQueue(pcp)).rejects.toThrow(PolicyViolationError);

  const rules = new Set(store.listPolicyDecisions().filter((d) => !d.allowed).map((d) => d.policy_rule_id));
  expect(rules).toEqual(new Set(['POL-003-real-retailer-cannot-claim-autonomy']));

  await closeBrowser(browser, context);
  store.close();
});

test('owned-store mode without proof of control is fully blocked', async () => {
  const store = new Store(':memory:');
  const owned = new StorefrontAdapter({
    ...createMockPokeMallAdapter(MOCK_URL).capabilities,
    retailer_id: 'my_store',
    kind: 'owned',
    allowed_modes: ['owned_store_autonomous'],
  });
  const engine = new PolicyEngine();
  engine.onDecision((d) => store.recordPolicyDecision(d));
  const ctx = (): PolicyContext => ({
    mode: 'owned_store_autonomous',
    capabilities: owned.capabilities,
    traceId: 'trace_e2e_poc',
    proofOfControl: { verified: false, allowlistedDomains: [] },
    paymentIsTestFixture: true,
    traceAuditActive: true,
  });

  const { browser, context } = await launchBrowser({ headless: true });
  const page = await context.newPage();
  const pcp = new PolicyCheckedPage({ page, engine, contextProvider: ctx, logger: silent, metrics });

  await expect(owned.openProductPage(pcp, `${MOCK_URL}/product/sv-151-etb`)).rejects.toThrow(PolicyViolationError);
  const blocked = store.listPolicyDecisions().filter((d) => !d.allowed);
  expect(blocked[0]!.policy_rule_id).toBe('POL-020-owned-store-proof-of-control');

  await closeBrowser(browser, context);
  store.close();
});

test('orchestrated assisted-mode run stops at the human handoff with no checkout actions', async () => {
  const handoffs: string[] = [];
  const rt = testRuntime({
    orchestrator: {
      handoffHandler: async (req) => {
        handoffs.push(req.reason);
        return 'skipped';
      },
    },
  });
  const [summary] = await rt.orchestrator.runWatchlist(
    watchlistFor([sandboxItem({ mode: 'third_party_user_assisted' })]),
  );

  expect(summary!.outcome).toBe('awaiting_human');
  expect(summary!.finalState).toBe('DONE');
  expect(handoffs.length).toBe(1);
  expect(handoffs[0]).toContain('reserved for humans');

  // The attempt paused at NEEDS_HUMAN_ACTION and nothing sensitive was attempted or allowed.
  const attempt = rt.store.getAttempt(summary!.attemptId)!;
  expect(attempt.state_history).toContain('NEEDS_HUMAN_ACTION');
  expect(attempt.state_history).not.toContain('ADD_TO_CART');
  expect(attempt.state_history).not.toContain('PLACE_ORDER');

  const decisions = rt.store.listPolicyDecisions(summary!.traceId);
  const sensitiveAllowed = decisions.filter(
    (d) => d.allowed && ['place_order', 'enter_payment', 'solve_captcha', 'advance_queue', 'add_to_cart'].includes(d.attempted_action),
  );
  expect(sensitiveAllowed).toEqual([]);
  expect(rt.store.listOrders().length).toBe(0);
  rt.store.close();
});

test('stealth/evasion techniques are blocked in every mode, including sandbox', async () => {
  const store = new Store(':memory:');
  const adapter = createMockPokeMallAdapter(MOCK_URL);
  const { engine, ctx } = harness('sandbox_autonomous', adapter, store);
  for (const technique of ['use_stealth_plugin', 'spoof_fingerprint', 'rotate_proxy_for_evasion', 'outsource_captcha', 'bypass_queue'] as const) {
    const d = engine.evaluate({ type: technique }, ctx());
    expect(d.allowed).toBe(false);
    expect(d.policy_rule_id).toBe('POL-000-forbidden-technique');
  }
  store.close();
});
