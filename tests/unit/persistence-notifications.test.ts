import { describe, expect, it } from 'vitest';
import { Logger } from '@pokebot/observability';
import { ConsoleChannel, DiscordStubChannel, EmailStubChannel, Notifier } from '@pokebot/notifications';
import { Store } from '@pokebot/persistence';

const silentLogger = new Logger({ silent: true });

describe('store: shopping attempts & crash recovery', () => {
  it('persists state history and finds resumable attempts', () => {
    const store = new Store(':memory:');
    store.createAttempt({ id: 'a1', trace_id: 't1', watchlist_id: 'w1', retailer_id: 'mock_pokemall', mode: 'sandbox_autonomous', state: 'INIT' });
    store.updateAttemptState('a1', 'ADD_TO_CART');
    expect(store.listResumableAttempts().map((a) => a.id)).toEqual(['a1']);

    store.updateAttemptState('a1', 'DONE', { outcome: 'purchased', total_cents: 4999 });
    expect(store.listResumableAttempts()).toEqual([]);

    const attempt = store.getAttempt('a1')!;
    expect(attempt.state_history).toEqual(['INIT', 'ADD_TO_CART', 'DONE']);
    expect(attempt.outcome).toBe('purchased');
    store.close();
  });

  it('does not consider NEEDS_HUMAN_ACTION resumable (a human owns it)', () => {
    const store = new Store(':memory:');
    store.createAttempt({ id: 'a2', trace_id: 't2', watchlist_id: 'w1', retailer_id: 'target', mode: 'third_party_user_assisted', state: 'INIT' });
    store.updateAttemptState('a2', 'NEEDS_HUMAN_ACTION');
    expect(store.listResumableAttempts()).toEqual([]);
    store.close();
  });

  it('records cart states idempotently', () => {
    const store = new Store(':memory:');
    store.createAttempt({ id: 'a3', trace_id: 't3', watchlist_id: 'w1', retailer_id: 'mock_pokemall', mode: 'sandbox_autonomous', state: 'INIT' });
    expect(store.recordCartState('a3', 'key-1', [{ productId: 'p', quantity: 1 }], 4999)).toBe(true);
    expect(store.recordCartState('a3', 'key-1', [{ productId: 'p', quantity: 1 }], 4999)).toBe(false);
    store.close();
  });

  it('tracks total spend across orders', () => {
    const store = new Store(':memory:');
    store.recordOrder({ id: 'o1', attempt_id: 'a', retailer_id: 'mock_pokemall', items: [], total_cents: 4999 });
    store.recordOrder({ id: 'o2', attempt_id: 'b', retailer_id: 'mock_pokemall', items: [], total_cents: 5999 });
    expect(store.totalSpendCents()).toBe(10_998);
    store.close();
  });

  it('persists policy decisions round-trip', () => {
    const store = new Store(':memory:');
    store.recordPolicyDecision({
      timestamp: new Date().toISOString(),
      trace_id: 'tX',
      mode: 'third_party_user_assisted',
      retailer_id: 'amazon',
      attempted_action: 'place_order',
      allowed: false,
      policy_rule_id: 'POL-010-assisted-mode-human-required',
      reason: 'humans place orders on third-party retailers',
      recommended_safe_alternative: 'hand off',
    });
    const rows = store.listPolicyDecisions('tX');
    expect(rows.length).toBe(1);
    expect(rows[0]!.allowed).toBe(false);
    expect(rows[0]!.policy_rule_id).toContain('POL-010');
    store.close();
  });
});

describe('notifier idempotency', () => {
  it('delivers each dedupe key to each channel at most once', async () => {
    const store = new Store(':memory:');
    const notifier = new Notifier(store, silentLogger);
    const email = new EmailStubChannel(silentLogger);
    const discord = new DiscordStubChannel(silentLogger);
    notifier.register(new ConsoleChannel(silentLogger));
    notifier.register(email);
    notifier.register(discord);

    const payload = { event: 'in_stock' as const, title: 'In stock!', body: 'go go go', dedupeKey: 'stock:1' };
    await notifier.notify(['email', 'discord'], payload);
    await notifier.notify(['email', 'discord'], payload); // duplicate
    expect(email.sent.length).toBe(1);
    expect(discord.sent.length).toBe(1);

    await notifier.notify(['email'], { ...payload, dedupeKey: 'stock:2' });
    expect(email.sent.length).toBe(2);
    store.close();
  });

  it('a failing channel does not break the fan-out', async () => {
    const store = new Store(':memory:');
    const notifier = new Notifier(store, silentLogger);
    const broken = {
      name: 'discord' as const,
      send: async () => {
        throw new Error('webhook down');
      },
    };
    const email = new EmailStubChannel(silentLogger);
    notifier.register(broken);
    notifier.register(email);
    await notifier.notify(['discord', 'email'], { event: 'error', title: 'x', body: 'y', dedupeKey: 'k1' });
    expect(email.sent.length).toBe(1);
    store.close();
  });
});
