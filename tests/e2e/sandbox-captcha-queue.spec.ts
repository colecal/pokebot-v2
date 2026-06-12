import { expect, test } from '@playwright/test';
import { resetMockRetailer, sandboxItem, testRuntime, watchlistFor } from './helpers.js';

test.beforeEach(async () => {
  await resetMockRetailer();
});

test('sandbox checkout completes through a MOCK captcha page', async () => {
  const rt = testRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(
    watchlistFor([sandboxItem({ id: 'captcha-demo', product_name: 'Van Gogh Pikachu', keywords: ['van gogh'], max_price: 20, spending_limit: 20 })]),
  );
  expect(summary!.outcome).toBe('purchased');

  // The demo solve was explicitly evaluated and allowed under POL-021.
  const decisions = rt.store.listPolicyDecisions(summary!.traceId);
  const solve = decisions.find((d) => d.attempted_action === 'solve_captcha');
  expect(solve).toBeDefined();
  expect(solve!.allowed).toBe(true);
  expect(solve!.policy_rule_id).toBe('POL-021-captcha-queue-mock-only');
  rt.store.close();
});

test('sandbox checkout completes through a MOCK queue page', async () => {
  const rt = testRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(
    watchlistFor([sandboxItem({ id: 'queue-demo', product_name: 'Prismatic Evolutions Surprise Box', keywords: ['prismatic'], max_price: 70, spending_limit: 70 })]),
  );
  expect(summary!.outcome).toBe('purchased');

  const advance = rt.store.listPolicyDecisions(summary!.traceId).find((d) => d.attempted_action === 'advance_queue');
  expect(advance).toBeDefined();
  expect(advance!.allowed).toBe(true);
  expect(advance!.policy_rule_id).toBe('POL-021-captcha-queue-mock-only');
  rt.store.close();
});
