/**
 * owned_store_autonomous: full autonomy is granted only with verified proof of
 * control AND a domain allowlist hit. The local mock retailer stands in for
 * the operator's own storefront (same cooperative DOM contract).
 */
import { expect, test } from '@playwright/test';
import { resetMockRetailer, sandboxItem, testRuntime, watchlistFor } from './helpers.js';

// sha256("test") — pins the proof-of-control token.
const TOKEN_SHA = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

const ownedStoreConfig = (domains: string[]) => ({
  owned_store: {
    domains,
    proof_of_control: { method: 'env_token', env_var: 'POKEBOT_OWNED_STORE_TOKEN', expected_token_sha256: TOKEN_SHA },
    production_payment_approved: false,
  },
});

function ownedRuntime() {
  return testRuntime({
    ownedStores: [{ retailer_id: 'my_owned_store', display_name: 'My Owned Store', base_url: 'http://127.0.0.1:4310' }],
  });
}

const ownedItem = () => sandboxItem({ mode: 'owned_store_autonomous', retailer_ids: ['my_owned_store'] });

test.beforeEach(async () => {
  await resetMockRetailer();
  delete process.env.POKEBOT_OWNED_STORE_TOKEN;
});

test('owned-store autonomy completes checkout with verified proof of control', async () => {
  process.env.POKEBOT_OWNED_STORE_TOKEN = 'test';
  const rt = ownedRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(watchlistFor([ownedItem()], ownedStoreConfig(['127.0.0.1'])));
  expect(summary!.outcome).toBe('purchased');
  expect(summary!.confirmationNumber).toMatch(/^MOCK-/);
  rt.store.close();
});

test('owned-store autonomy is blocked when the proof token is wrong', async () => {
  process.env.POKEBOT_OWNED_STORE_TOKEN = 'not-the-token';
  const rt = ownedRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(watchlistFor([ownedItem()], ownedStoreConfig(['127.0.0.1'])));
  expect(summary!.outcome).toBe('blocked_by_policy');
  expect(rt.store.listOrders().length).toBe(0);
  rt.store.close();
});

test('owned-store autonomy is blocked when the host is not on the domain allowlist', async () => {
  process.env.POKEBOT_OWNED_STORE_TOKEN = 'test';
  const rt = ownedRuntime();
  const [summary] = await rt.orchestrator.runWatchlist(watchlistFor([ownedItem()], ownedStoreConfig(['shop.other-domain.test'])));
  expect(summary!.outcome).toBe('blocked_by_policy');
  expect(summary!.detail).toContain('allowlist');
  rt.store.close();
});
