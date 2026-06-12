import { describe, expect, it } from 'vitest';
import { AgentStatusHub, type HubMessage } from '@pokebot/observability';

const base = { watchlistItemId: 'w1', productName: '151 ETB', retailerId: 'mock_pokemall', mode: 'sandbox_autonomous' };

describe('AgentStatusHub', () => {
  it('creates and merges agent status', () => {
    const hub = new AgentStatusHub();
    hub.upsert('a1', { ...base, phase: 'monitoring', state: 'INIT' });
    hub.upsert('a1', { ...base, priceCents: 4999, availability: 'in_stock' });
    const [agent] = hub.snapshot().agents;
    expect(agent!.phase).toBe('monitoring'); // preserved through merge
    expect(agent!.priceCents).toBe(4999);
    expect(agent!.availability).toBe('in_stock');
  });

  it('broadcasts status and event messages to subscribers', () => {
    const hub = new AgentStatusHub();
    const msgs: HubMessage[] = [];
    const unsub = hub.subscribe((m) => msgs.push(m));
    hub.upsert('a1', { ...base, phase: 'checkout', state: 'PLACE_ORDER' });
    hub.event('a1', 'purchased', 'Order placed');
    unsub();
    hub.event('a1', 'after', 'should not be seen');

    expect(msgs).toHaveLength(2);
    expect(msgs[0]!.kind).toBe('status');
    expect(msgs[1]).toMatchObject({ kind: 'event', event: { type: 'purchased' } });
  });

  it('keeps a bounded, newest-first event buffer in snapshots', () => {
    const hub = new AgentStatusHub(3);
    for (let i = 0; i < 5; i++) hub.event('a1', 'tick', `e${i}`);
    const events = hub.snapshot().events;
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.message)).toEqual(['e4', 'e3', 'e2']);
  });

  it('stamps lastEvent onto the agent status', () => {
    const hub = new AgentStatusHub();
    hub.upsert('a1', { ...base, phase: 'handoff', state: 'NEEDS_HUMAN_ACTION' });
    hub.event('a1', 'handoff', 'Ready for you');
    expect(hub.snapshot().agents[0]!.lastEvent).toBe('Ready for you');
  });
});
