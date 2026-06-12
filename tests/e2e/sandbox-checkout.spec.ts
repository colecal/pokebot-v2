import { expect, test } from '@playwright/test';
import { resetMockRetailer, sandboxItem, testRuntime, watchlistFor } from './helpers.js';

test.beforeEach(async () => {
  await resetMockRetailer();
});

test('sandbox autonomous checkout completes end-to-end', async () => {
  const rt = testRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(watchlistFor([sandboxItem()]));

  expect(summary!.outcome).toBe('purchased');
  expect(summary!.finalState).toBe('DONE');
  expect(summary!.confirmationNumber).toMatch(/^MOCK-/);
  expect(summary!.totalCents).toBe(4999);

  // Order persisted locally…
  const orders = rt.store.listOrders();
  expect(orders.length).toBe(1);
  expect(orders[0]!.payment_fixture_id).toBe('test_visa_ok');

  // …and the mock retailer recorded it too.
  const remote = (await (await fetch('http://127.0.0.1:4310/__admin/orders')).json()) as unknown[];
  expect(remote.length).toBe(1);

  // Full audit: every sensitive action decision was logged.
  const decisions = rt.store.listPolicyDecisions(summary!.traceId);
  const actions = decisions.map((d) => d.attempted_action);
  for (const sensitive of ['add_to_cart', 'enter_shipping', 'enter_payment', 'place_order'] as const) {
    expect(actions).toContain(sensitive);
  }
  expect(decisions.every((d) => d.allowed)).toBe(true);

  // State machine history is complete and persisted.
  const attempt = rt.store.getAttempt(summary!.attemptId)!;
  expect(attempt.state_history).toEqual(
    expect.arrayContaining(['SEARCH_PRODUCT', 'ADD_TO_CART', 'ENTER_TEST_PAYMENT_FIXTURE', 'PLACE_ORDER', 'CAPTURE_CONFIRMATION', 'DONE']),
  );
  rt.store.close();
});

test('sandbox checkout applies allowed promo codes', async () => {
  const rt = testRuntime({ orchestrator: { promoCode: 'PIKA10', handoffHandler: async () => 'skipped' } });
  const [summary] = await rt.orchestrator.runWatchlist(watchlistFor([sandboxItem()]));
  expect(summary!.outcome).toBe('purchased');
  expect(summary!.totalCents).toBe(4499); // 4999 − 10%
  rt.store.close();
});

test('price limit stops the purchase before checkout', async () => {
  const rt = testRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(
    watchlistFor([sandboxItem({ id: 'expensive', product_name: 'Charizard Ultra-Premium Collection', keywords: ['ultra-premium'], max_price: 100, spending_limit: 100 })]),
  );
  expect(summary!.outcome).toBe('price_above_limit');
  expect(rt.store.listOrders().length).toBe(0);
  rt.store.close();
});

test('out-of-stock products are reported, not purchased', async () => {
  const rt = testRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(
    watchlistFor([sandboxItem({ id: 'oos', product_name: 'Obsidian Flames Charizard', keywords: ['obsidian flames'] })]),
  );
  expect(summary!.outcome).toBe('not_available');
  rt.store.close();
});

test('spending limit blocks a second order that would exceed it', async () => {
  const { rmSync } = await import('node:fs');
  rmSync('artifacts/e2e-spend.sqlite', { force: true });
  const rt = testRuntime({ dbPath: 'artifacts/e2e-spend.sqlite' });
  // First purchase: $49.99 against a $60 limit.
  const wl = watchlistFor([sandboxItem({ spending_limit: 60 })]);
  const [first] = await rt.orchestrator.runWatchlist(wl);
  expect(first!.outcome).toBe('purchased');
  // Second run seeds spent=4999; another 4999 would exceed 6000.
  const [second] = await rt.orchestrator.runWatchlist(wl);
  expect(second!.outcome).toBe('blocked_by_policy');
  expect(rt.store.listOrders().length).toBe(1);
  rt.store.close();
});
