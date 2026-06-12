import { describe, expect, it } from 'vitest';
import { createRuntime } from '@pokebot/agent-orchestrator';
import { MockCommerceApiProvider } from '@pokebot/commerce-api';
import { parseWatchlist, type WatchlistFile } from '@pokebot/watchlists';

function apiWatchlist(scopes: string[], overrides: Record<string, unknown> = {}): WatchlistFile {
  return parseWatchlist(
    JSON.stringify({
      version: 1,
      approved_api: { provider: 'mock_commerce_api', granted_scopes: scopes },
      items: [
        {
          id: 'api-item',
          product_name: '151 Elite Trainer Box',
          keywords: ['151'],
          retailer_ids: ['approved_api'],
          sku: 'PKM-151-ETB',
          max_price: 60,
          max_quantity: 1,
          priority: 1,
          mode: 'approved_api_autonomous',
          notification_channels: ['console'],
          spending_limit: 120,
          ...overrides,
        },
      ],
    }),
    'json',
  );
}

function seededProvider(priceCents = 4999, stock = 5): MockCommerceApiProvider {
  const provider = new MockCommerceApiProvider();
  provider.seed([{ id: 'PKM-151-ETB', name: '151 Elite Trainer Box', priceCents, available: stock > 0, stock }]);
  return provider;
}

function runtimeWith(provider: MockCommerceApiProvider) {
  return createRuntime({
    dbPath: ':memory:',
    silentLogs: true,
    logFile: 'artifacts/logs/test.jsonl',
    orchestrator: { apiProvider: provider },
  });
}

describe('approved_api_autonomous mode', () => {
  it('completes a purchase through the official API with full scopes', async () => {
    const provider = seededProvider();
    const rt = runtimeWith(provider);
    const summaries = await rt.orchestrator.runWatchlist(apiWatchlist(['products:read', 'inventory:read', 'orders:create']));
    expect(summaries[0]!.outcome).toBe('purchased');
    expect(summaries[0]!.confirmationNumber).toMatch(/^API-/);
    expect(provider.orders.length).toBe(1);
    expect(rt.store.listOrders().length).toBe(1);
    // every api_call decision was logged
    const decisions = rt.store.listPolicyDecisions();
    expect(decisions.filter((d) => d.attempted_action === 'api_call' && d.allowed).length).toBeGreaterThanOrEqual(3);
    rt.store.close();
  });

  it('blocks the order when orders:create scope is missing', async () => {
    const provider = seededProvider();
    const rt = runtimeWith(provider);
    const summaries = await rt.orchestrator.runWatchlist(apiWatchlist(['products:read', 'inventory:read']));
    expect(summaries[0]!.outcome).toBe('blocked_by_policy');
    expect(summaries[0]!.detail).toContain('POL-030');
    expect(provider.orders.length).toBe(0);
    const blocked = rt.store.listPolicyDecisions().filter((d) => !d.allowed);
    expect(blocked.some((d) => d.policy_rule_id === 'POL-030-approved-api-scope')).toBe(true);
    rt.store.close();
  });

  it('respects max_price', async () => {
    const provider = seededProvider(9999);
    const rt = runtimeWith(provider);
    const summaries = await rt.orchestrator.runWatchlist(apiWatchlist(['products:read', 'inventory:read', 'orders:create']));
    expect(summaries[0]!.outcome).toBe('price_above_limit');
    expect(provider.orders.length).toBe(0);
    rt.store.close();
  });

  it('reports unavailable inventory without ordering', async () => {
    const provider = seededProvider(4999, 0);
    const rt = runtimeWith(provider);
    const summaries = await rt.orchestrator.runWatchlist(apiWatchlist(['products:read', 'inventory:read', 'orders:create']));
    expect(summaries[0]!.outcome).toBe('not_available');
    rt.store.close();
  });

  it('persists the full state history for audit', async () => {
    const provider = seededProvider();
    const rt = runtimeWith(provider);
    const [summary] = await rt.orchestrator.runWatchlist(apiWatchlist(['products:read', 'inventory:read', 'orders:create']));
    const attempt = rt.store.getAttempt(summary!.attemptId)!;
    expect(attempt.state_history).toContain('VERIFY_POLICY_MODE');
    expect(attempt.state_history).toContain('PLACE_ORDER');
    expect(attempt.state_history.at(-1)).toBe('DONE');
    rt.store.close();
  });
});
