import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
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

afterAll(() => {
  server.close();
});

describe('mock retailer HTTP surface', () => {
  it('serves health', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect((await res.json()).retailer).toBe('mock_pokemall');
  });

  it('returns search results with machine-readable attributes', async () => {
    const html = await (await fetch(`${base}/search?q=elite trainer box`)).text();
    expect(html).toContain('data-product-id="sv-151-etb"');
    expect(html).toContain('data-price-cents="4999"');
    expect(html).toContain('data-availability="in_stock"');
  });

  it('serves product pages with availability states', async () => {
    const inStock = await (await fetch(`${base}/product/sv-151-etb`)).text();
    expect(inStock).toContain('data-status="in_stock"');
    const low = await (await fetch(`${base}/product/crown-zenith-etb`)).text();
    expect(low).toContain('data-status="low_stock"');
    const oos = await (await fetch(`${base}/product/op-charizard`)).text();
    expect(oos).toContain('data-status="out_of_stock"');
    expect(oos).toContain('disabled');
  });

  it('serves malformed product data for resilience testing', async () => {
    const html = await (await fetch(`${base}/product/malformed`)).text();
    expect(html).not.toContain('data-cents');
    expect(html).toContain('data-status="???"');
  });

  it('flips prices on the price-flux product', async () => {
    const a = await (await fetch(`${base}/product/price-flux`)).text();
    const b = await (await fetch(`${base}/product/price-flux`)).text();
    const price = (html: string) => /data-cents="(\d+)"/.exec(html)?.[1];
    expect(price(a)).not.toBe(price(b));
  });

  it('simulates out-of-stock after add-to-cart', async () => {
    const res = await fetch(`${base}/cart/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'productId=oos-after-add&quantity=1&priceCents=2999',
    });
    const html = await res.text();
    expect(html).toContain('id="add-error"');
  });

  it('serves a 429 rate-limit page', async () => {
    const res = await fetch(`${base}/rate-limit`);
    expect(res.status).toBe(429);
    expect(await res.text()).toContain('data-mock-rate-limit');
  });

  it('recovers on the flaky endpoint after two 503s (retryable server error)', async () => {
    expect((await fetch(`${base}/flaky`)).status).toBe(503);
    expect((await fetch(`${base}/flaky`)).status).toBe(503);
    const ok = await fetch(`${base}/flaky`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('flaky-ok');
  });

  it('serves login / captcha-free pages with detector hooks', async () => {
    const login = await (await fetch(`${base}/login`)).text();
    expect(login).toContain('data-mock-login');
    expect(login).toContain('type="password"');
  });

  it('resets via the admin hook', async () => {
    const res = await fetch(`${base}/__admin/reset`, { method: 'POST' });
    expect((await res.json()).ok).toBe(true);
  });

  it('allows flipping availability via the admin hook (restock simulation)', async () => {
    const flip = await fetch(`${base}/__admin/availability`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: 'op-charizard', availability: 'in_stock' }),
    });
    expect((await flip.json()).ok).toBe(true);
    const html = await (await fetch(`${base}/product/op-charizard`)).text();
    expect(html).toContain('data-status="in_stock"');
    await fetch(`${base}/__admin/reset`, { method: 'POST' });
  });
});
