import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { FlowRunner, FlowSchema, heuristicPromptHandler, type Flow } from '@pokebot/flow-builder';
import { AgentStatusHub } from '@pokebot/observability';
import { createMockRetailerApp } from '@pokebot/mock-retailers';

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
beforeEach(async () => {
  await fetch(`${base}/__admin/reset`, { method: 'POST' });
});

function checkoutFlow(targetUrl: string): Flow {
  return FlowSchema.parse({
    name: 'checkout',
    target: { base_url: targetUrl, i_own_this: true },
    payment_fixture: { card: '4242424242424242', expiry: '12/30', cvc: '123' },
    steps: [
      { type: 'goto', url: `${targetUrl}/product/queue-gated` },
      { type: 'click', selector: '#add-to-cart' },
      { type: 'waitFor', selector: '#cart-total' },
      { type: 'goto', url: `${targetUrl}/checkout` },
      { type: 'advanceQueue', advanceSelector: '#queue-advance', queueSelector: '[data-mock-queue]', maxAdvances: 20, pollMs: 100 },
      { type: 'waitFor', selector: 'form[data-mock-shipping]' },
      { type: 'fill', selector: '#ship-name', value: 'Ada' },
      { type: 'fill', selector: '#ship-address', value: '1 Way' },
      { type: 'fill', selector: '#ship-city', value: 'Viridian' },
      { type: 'fill', selector: '#ship-state', value: 'KA' },
      { type: 'fill', selector: '#ship-zip', value: '00001' },
      { type: 'fill', selector: '#ship-country', value: 'US' },
      { type: 'click', selector: '#shipping-continue' },
      { type: 'enterPayment', cardSelector: '#card-number', expirySelector: '#card-expiry', cvcSelector: '#card-cvc', submitSelector: '#payment-continue' },
      { type: 'waitFor', selector: '#order-total' },
      { type: 'placeOrder', selector: '#place-order', confirmationSelector: '[data-mock-confirmation]' },
      { type: 'assertText', text: 'Order confirmed' },
    ],
  });
}

describe('FlowRunner', () => {
  it('runs a full autonomous checkout (queue + payment + place order) against an authorized local target', async () => {
    const hub = new AgentStatusHub();
    const runner = new FlowRunner({ headless: true, statusHub: hub });
    const result = await runner.run(checkoutFlow(base));

    expect(result.authorized.authorized).toBe(true);
    expect(result.completed).toBe(true);
    expect(result.steps.every((s) => s.status === 'ok')).toBe(true);

    // The mock retailer recorded the order.
    const orders = (await (await fetch(`${base}/__admin/orders`)).json()) as unknown[];
    expect(orders.length).toBe(1);

    // The dashboard hub saw the queue advance and order placement.
    const agent = hub.snapshot().agents[0]!;
    expect(agent.phase).toBe('done');
  });

  it('pauses every sensitive step when the target is NOT authorized', async () => {
    // Declared target is an external retailer (not localhost, no ownership/token),
    // so the authorizer refuses sensitive steps. Steps navigate to the live mock
    // only so non-sensitive steps have a real page to act on.
    const flow = FlowSchema.parse({
      name: 'unauthorized',
      target: { base_url: 'https://www.some-real-retailer.test', i_own_this: false },
      payment_fixture: { card: '4242424242424242', expiry: '12/30', cvc: '123' },
      steps: [
        { type: 'goto', url: `${base}/product/queue-gated` },
        { type: 'advanceQueue', advanceSelector: '#queue-advance', queueSelector: '[data-mock-queue]', maxAdvances: 5, pollMs: 100 },
        { type: 'enterPayment', cardSelector: '#card-number', expirySelector: '#card-expiry', cvcSelector: '#card-cvc' },
        { type: 'placeOrder', selector: '#place-order' },
      ],
    });

    const runner = new FlowRunner({ headless: true, onUnauthorized: () => 'pause' });
    const result = await runner.run(flow);

    expect(result.authorized.authorized).toBe(false);
    const paused = result.steps.filter((s) => s.status === 'paused');
    expect(paused.map((s) => s.step.type)).toEqual(['advanceQueue', 'enterPayment', 'placeOrder']);

    // No order placed.
    const orders = (await (await fetch(`${base}/__admin/orders`)).json()) as unknown[];
    expect(orders.length).toBe(0);
  });

  it('aborts on the first sensitive step when configured to abort', async () => {
    const flow = FlowSchema.parse({
      name: 'abort',
      target: { base_url: 'https://external.test', i_own_this: false },
      steps: [
        { type: 'goto', url: `${base}/product/queue-gated` },
        { type: 'advanceQueue', advanceSelector: '#queue-advance', queueSelector: '[data-mock-queue]', maxAdvances: 5, pollMs: 100 },
        { type: 'placeOrder', selector: '#place-order' },
      ],
    });
    const runner = new FlowRunner({ headless: true, onUnauthorized: () => 'abort' });
    const result = await runner.run(flow);
    expect(result.completed).toBe(false);
    expect(result.steps.filter((s) => s.status === 'paused')).toHaveLength(1);
    expect(result.steps.find((s) => s.step.type === 'placeOrder')).toBeUndefined();
  });

  it('runs a prompt step via the heuristic handler', async () => {
    const flow = FlowSchema.parse({
      name: 'prompt-demo',
      target: { base_url: base },
      steps: [
        { type: 'goto', url: `${base}/product/sv-151-etb` },
        { type: 'prompt', instruction: 'assert 151 Elite Trainer Box', sensitive: false },
      ],
    });
    const runner = new FlowRunner({ headless: true, promptHandler: heuristicPromptHandler });
    const result = await runner.run(flow);
    expect(result.completed).toBe(true);
    expect(result.steps[1]!.detail).toContain('saw');
  });
});
