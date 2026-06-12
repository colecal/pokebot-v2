import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { Supervisor, createRuntime } from '@pokebot/agent-orchestrator';
import { createMockRetailerApp } from '@pokebot/mock-retailers';
import { parseWatchlist, type WatchlistFile } from '@pokebot/watchlists';

let server: Server;
let base: string;

beforeAll(async () => {
  const { app } = createMockRetailerApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => server.close());

function fleet(items: Array<Record<string, unknown>>): WatchlistFile {
  return parseWatchlist(JSON.stringify({ version: 1, items }), 'json');
}

function item(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    retailer_ids: ['mock_pokemall'],
    max_price: 120,
    max_quantity: 1,
    priority: 1,
    mode: 'sandbox_autonomous',
    notification_channels: ['console'],
    spending_limit: 300,
    cooldown_minutes: 1,
    ...overrides,
  };
}

function runtime() {
  return createRuntime({ dbPath: ':memory:', silentLogs: true, mockRetailerUrl: base, orchestrator: { headless: true, maxAvailabilityPolls: 1 } });
}

describe('Supervisor fleet', () => {
  it('runs multiple agents to terminal outcomes and reports live status', async () => {
    const rt = runtime();
    const supervisor = new Supervisor(rt.orchestrator, rt.statusHub, rt.logger, { cooldownMs: 50 });
    const wl = fleet([
      item({ id: 'a-151', product_name: 'Scarlet & Violet 151 Elite Trainer Box', keywords: ['151', 'elite trainer box'] }),
      item({ id: 'b-handoff', product_name: 'Van Gogh Pikachu', keywords: ['van gogh'], require_manual_review: true }),
    ]);

    const records = await supervisor.run(wl);
    const byId = Object.fromEntries(records.map((r) => [r.itemId, r]));
    expect(byId['a-151']!.finalOutcome).toBe('purchased');
    expect(byId['b-handoff']!.finalOutcome).toBe('awaiting_human');

    const agents = rt.statusHub.snapshot().agents;
    expect(agents).toHaveLength(2);
    expect(agents.find((a) => a.watchlistItemId === 'a-151')!.phase).toBe('done');
    expect(agents.find((a) => a.watchlistItemId === 'b-handoff')!.phase).toBe('handoff');
    rt.store.close();
  });

  it('retries an out-of-stock agent on a cooldown until max cycles', async () => {
    const rt = runtime();
    const supervisor = new Supervisor(rt.orchestrator, rt.statusHub, rt.logger, { cooldownMs: 20, maxCyclesPerAgent: 3 });
    const wl = fleet([item({ id: 'oos', product_name: 'Obsidian Flames Charizard', keywords: ['obsidian flames'] })]);

    const [record] = await supervisor.run(wl);
    expect(record!.finalOutcome).toBe('not_available');
    expect(record!.cycles).toBe(3); // retried up to the cap
    rt.store.close();
  });

  it('marks an agent as in_stock then buys when the product restocks mid-watch', async () => {
    await fetch(`${base}/__admin/reset`, { method: 'POST' });
    const rt = runtime();
    const supervisor = new Supervisor(rt.orchestrator, rt.statusHub, rt.logger, { cooldownMs: 60, maxCyclesPerAgent: 5 });
    const wl = fleet([item({ id: 'restock', product_name: 'Obsidian Flames Charizard', keywords: ['obsidian flames'] })]);

    // Restock deterministically after the first cycle reports out-of-stock and
    // enters cooldown — so we know at least one cycle saw it unavailable first.
    let restocked = false;
    const unsub = rt.statusHub.subscribe((m) => {
      if (!restocked && m.kind === 'event' && m.event.type === 'cooldown') {
        restocked = true;
        void fetch(`${base}/__admin/availability`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ productId: 'op-charizard', availability: 'in_stock' }),
        });
      }
    });

    const [record] = await supervisor.run(wl);
    unsub();
    expect(record!.finalOutcome).toBe('purchased');
    expect(record!.cycles).toBeGreaterThanOrEqual(2);
    await fetch(`${base}/__admin/reset`, { method: 'POST' });
    rt.store.close();
  });

  it('reports an error agent when no adapter is registered', async () => {
    const rt = runtime();
    const supervisor = new Supervisor(rt.orchestrator, rt.statusHub, rt.logger, { cooldownMs: 10, maxCyclesPerAgent: 1 });
    const wl = fleet([item({ id: 'ghost', product_name: 'Nope', retailer_ids: ['nonexistent_retailer'] })]);
    const [record] = await supervisor.run(wl);
    expect(record!.finalOutcome).toBe('no_adapter');
    expect(rt.statusHub.snapshot().agents[0]!.phase).toBe('error');
    rt.store.close();
  });

  it('stops cooperatively when stop() is called', async () => {
    const rt = runtime();
    const supervisor = new Supervisor(rt.orchestrator, rt.statusHub, rt.logger, { cooldownMs: 5_000, maxCyclesPerAgent: 10 });
    const wl = fleet([item({ id: 'oos', product_name: 'Obsidian Flames Charizard', keywords: ['obsidian flames'] })]);
    const runPromise = supervisor.run(wl);
    setTimeout(() => supervisor.stop(), 100);
    const records = await runPromise;
    expect(records[0]!.cycles).toBeLessThan(10);
    rt.store.close();
  });
});
