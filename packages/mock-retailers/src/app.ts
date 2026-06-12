import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { MOCK_PRODUCTS, type MockProduct } from './fixtures.js';

interface CartItem {
  productId: string;
  quantity: number;
  unitPriceCents: number;
}

interface Session {
  cart: CartItem[];
  promoDiscountPct: number;
  captchaSolved: boolean;
  queuePosition: number | null;
  shipping?: Record<string, string>;
  paymentOk?: boolean;
}

export interface MockOrderRecord {
  id: string;
  confirmationNumber: string;
  items: CartItem[];
  totalCents: number;
  createdAt: string;
}

const CAPTCHA_ANSWER = 'raichu';
const PROMO_CODES: Record<string, number> = { PIKA10: 10 };
const DECLINED_CARD = '4000000000000002';

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title} · PokéMall</title>
<style>body{font-family:system-ui;margin:2rem;max-width:760px}a.product-card{display:block;border:1px solid #ccc;padding:1rem;margin:.5rem 0;text-decoration:none;color:inherit}button{padding:.5rem 1rem}label{display:block;margin:.5rem 0}.error{color:#b00020;font-weight:bold}</style>
</head>
<body><header><a href="/">PokéMall</a> — local mock retailer (test environment, no real commerce)</header><main>${body}</main></body></html>`;
}

export function createMockRetailerApp(): { app: express.Express; orders: MockOrderRecord[]; reset: () => void } {
  const app = express();
  app.use(express.urlencoded({ extended: true }));

  const products = new Map<string, MockProduct>(MOCK_PRODUCTS.map((p) => [p.id, { ...p }]));
  const sessions = new Map<string, Session>();
  const orders: MockOrderRecord[] = [];
  let fluxToggle = false;
  let flakyFailuresRemaining = 2;

  const reset = (): void => {
    sessions.clear();
    orders.length = 0;
    fluxToggle = false;
    flakyFailuresRemaining = 2;
    products.clear();
    for (const p of MOCK_PRODUCTS) products.set(p.id, { ...p });
  };

  function session(req: Request, res: Response): Session {
    const cookie = req.headers.cookie ?? '';
    let sid = /(?:^|;\s*)sid=([^;]+)/.exec(cookie)?.[1];
    if (!sid || !sessions.has(sid)) {
      sid = randomUUID();
      sessions.set(sid, { cart: [], promoDiscountPct: 0, captchaSolved: false, queuePosition: null });
      res.setHeader('Set-Cookie', `sid=${sid}; Path=/; HttpOnly`);
    }
    return sessions.get(sid)!;
  }

  function currentPrice(p: MockProduct): number {
    if (p.priceFlux) {
      fluxToggle = !fluxToggle;
      return p.priceFlux[fluxToggle ? 1 : 0];
    }
    return p.priceCents;
  }

  function cartTotal(s: Session): number {
    const sub = s.cart.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);
    return Math.round(sub * (1 - s.promoDiscountPct / 100));
  }

  app.get('/health', (_req, res) => {
    res.json({ ok: true, retailer: 'mock_pokemall' });
  });

  app.get('/', (_req, res) => {
    res.send(layout('Home', `<h1>PokéMall</h1><p>Local mock retailer for sandbox testing.</p><a href="/search?q=pokemon">Browse products</a>`));
  });

  app.get('/search', (req, res) => {
    const q = String(req.query.q ?? '').toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const hits = [...products.values()].filter(
      (p) => !p.malformed && (terms.length === 0 || terms.every((t) => p.name.toLowerCase().includes(t) || t === 'pokemon' || t === 'pokémon')),
    );
    const cards = hits
      .map(
        (p) => `<a class="product-card" href="/product/${p.id}" data-product-id="${p.id}" data-price-cents="${p.priceCents}" data-availability="${p.availability}">
<span class="product-name">${p.name}</span> — <span class="price">$${(p.priceCents / 100).toFixed(2)}</span> <span class="availability">${p.availability}</span></a>`,
      )
      .join('\n');
    res.send(layout('Search', `<h1>Search results for "${q}"</h1>${cards || '<p>No results.</p>'}`));
  });

  app.get('/product/:id', (req, res) => {
    const p = products.get(req.params.id as string);
    if (!p) {
      res.status(404).send(layout('Not found', '<h1>Product not found</h1>'));
      return;
    }
    if (p.malformed) {
      // Deliberately broken markup: no price data attribute, bogus availability.
      res.send(layout(p.name, `<h1 data-testid="product-name">${p.name}</h1><div id="price">$NaN</div><div id="availability" data-status="???">maybe</div>`));
      return;
    }
    const price = currentPrice(p);
    const disabled = p.availability === 'out_of_stock' ? 'disabled' : '';
    res.send(
      layout(
        p.name,
        `<h1 data-testid="product-name">${p.name}</h1>
<p>SKU: <span id="sku">${p.sku}</span></p>
<p>Price: <span id="price" data-cents="${price}">$${(price / 100).toFixed(2)}</span></p>
<p>Status: <span id="availability" data-status="${p.availability}">${p.availability.replace('_', ' ')}</span></p>
<form method="post" action="/cart/add">
  <input type="hidden" name="productId" value="${p.id}">
  <input type="hidden" name="priceCents" value="${price}">
  <label>Qty <input id="quantity" name="quantity" type="number" value="1" min="1"></label>
  <button id="add-to-cart" type="submit" ${disabled}>Add to Cart</button>
</form>`,
      ),
    );
  });

  app.post('/cart/add', (req, res) => {
    const s = session(req, res);
    const p = products.get(String(req.body.productId));
    if (!p) {
      res.status(400).send(layout('Error', '<p id="add-error" class="error">Unknown product</p>'));
      return;
    }
    if (p.availability === 'out_of_stock' || p.oosAfterAdd) {
      res.send(
        layout(p.name, `<h1 data-testid="product-name">${p.name}</h1><p id="add-error" class="error">Sorry — this item just went out of stock.</p>`),
      );
      return;
    }
    const quantity = Math.max(1, Number(req.body.quantity ?? 1));
    const existing = s.cart.find((i) => i.productId === p.id);
    if (existing) existing.quantity = quantity; // idempotent: re-adding sets, not stacks
    else s.cart.push({ productId: p.id, quantity, unitPriceCents: Number(req.body.priceCents) || p.priceCents });
    res.redirect('/cart');
  });

  app.get('/cart', (req, res) => {
    const s = session(req, res);
    const rows = s.cart
      .map((i) => `<li>${products.get(i.productId)?.name ?? i.productId} × ${i.quantity} — $${((i.quantity * i.unitPriceCents) / 100).toFixed(2)}</li>`)
      .join('');
    res.send(
      layout(
        'Cart',
        `<h1>Your Cart</h1><ul>${rows || '<li>empty</li>'}</ul>
<p>Total: <span id="cart-total" data-cents="${cartTotal(s)}">$${(cartTotal(s) / 100).toFixed(2)}</span>${s.promoDiscountPct ? ` (promo −${s.promoDiscountPct}%)` : ''}</p>
<form method="post" action="/cart/promo"><input id="promo-code" name="code" placeholder="Promo code"><button id="apply-promo" type="submit">Apply</button></form>
<a id="checkout-link" href="/checkout">Proceed to checkout</a>`,
      ),
    );
  });

  app.post('/cart/promo', (req, res) => {
    const s = session(req, res);
    s.promoDiscountPct = PROMO_CODES[String(req.body.code ?? '').toUpperCase()] ?? 0;
    res.redirect('/cart');
  });

  app.get('/checkout', (req, res) => {
    const s = session(req, res);
    if (s.cart.length === 0) {
      res.redirect('/cart');
      return;
    }
    const needsCaptcha = s.cart.some((i) => products.get(i.productId)?.captchaGated) && !s.captchaSolved;
    if (needsCaptcha) {
      // Cooperative DEMO captcha: the answer is exposed via data-answer because
      // this page exists to test agent behavior, not to keep bots out.
      res.send(
        layout(
          'Security check',
          `<div data-mock-captcha data-answer="${CAPTCHA_ANSWER}">
<h1>Security check (mock)</h1>
<p id="captcha-question">Demo question: what does Pikachu evolve into? (lowercase)</p>
<form method="post" action="/captcha/solve"><input id="captcha-answer" name="answer"><button id="captcha-submit" type="submit">Verify</button></form>
</div>`,
        ),
      );
      return;
    }
    const queueItem = s.cart.some((i) => products.get(i.productId)?.queueGated);
    if (queueItem) {
      if (s.queuePosition === null) s.queuePosition = 2;
      if (s.queuePosition > 0) {
        res.send(
          layout(
            'Waiting room',
            `<div data-mock-queue><h1>You are in line (mock queue)</h1>
<p>Queue position: <span id="queue-position">${s.queuePosition}</span></p>
<form method="post" action="/queue/advance"><button id="queue-advance" type="submit">Check position</button></form></div>`,
          ),
        );
        return;
      }
    }
    res.redirect('/checkout/shipping');
  });

  app.post('/captcha/solve', (req, res) => {
    const s = session(req, res);
    if (String(req.body.answer ?? '').trim().toLowerCase() === CAPTCHA_ANSWER) s.captchaSolved = true;
    res.redirect('/checkout');
  });

  app.post('/queue/advance', (req, res) => {
    const s = session(req, res);
    if (s.queuePosition !== null && s.queuePosition > 0) s.queuePosition -= 1;
    res.redirect('/checkout');
  });

  app.get('/checkout/shipping', (req, res) => {
    session(req, res);
    res.send(
      layout(
        'Shipping',
        `<h1>Shipping</h1><form data-mock-shipping method="post" action="/checkout/shipping">
<label>Name <input id="ship-name" name="name" required></label>
<label>Address <input id="ship-address" name="address" required></label>
<label>City <input id="ship-city" name="city" required></label>
<label>State <input id="ship-state" name="state" required></label>
<label>ZIP <input id="ship-zip" name="zip" required></label>
<label>Country <input id="ship-country" name="country" required></label>
<button id="shipping-continue" type="submit">Continue</button></form>`,
      ),
    );
  });

  app.post('/checkout/shipping', (req, res) => {
    const s = session(req, res);
    s.shipping = req.body as Record<string, string>;
    res.redirect('/checkout/payment');
  });

  const paymentPage = (error?: string): string =>
    layout(
      'Payment',
      `<h1>Payment (test fixtures only)</h1>${error ? `<p id="payment-error" class="error">${error}</p>` : ''}
<form data-mock-payment method="post" action="/checkout/payment">
<label>Card number <input id="card-number" name="cardNumber" autocomplete="cc-number" required></label>
<label>Expiry <input id="card-expiry" name="expiry" required></label>
<label>CVC <input id="card-cvc" name="cvc" required></label>
<button id="payment-continue" type="submit">Continue</button></form>`,
    );

  app.get('/checkout/payment', (req, res) => {
    session(req, res);
    res.send(paymentPage());
  });

  app.post('/checkout/payment', (req, res) => {
    const s = session(req, res);
    const card = String(req.body.cardNumber ?? '').replace(/\s/g, '');
    if (card === DECLINED_CARD) {
      res.send(paymentPage('Your test card was declined.'));
      return;
    }
    s.paymentOk = true;
    res.redirect('/checkout/review');
  });

  app.get('/checkout/review', (req, res) => {
    const s = session(req, res);
    if (!s.paymentOk) {
      res.redirect('/checkout/payment');
      return;
    }
    const total = cartTotal(s);
    const qty = s.cart.reduce((sum, i) => sum + i.quantity, 0);
    res.send(
      layout(
        'Review order',
        `<h1>Review your order</h1>
<p>Items: <span id="order-quantity" data-quantity="${qty}">${qty}</span></p>
<p>Total: <span id="order-total" data-cents="${total}">$${(total / 100).toFixed(2)}</span></p>
<form method="post" action="/checkout/place"><button id="place-order" data-mock-place-order type="submit">Place Order</button></form>`,
      ),
    );
  });

  app.post('/checkout/place', (req, res) => {
    const s = session(req, res);
    const total = cartTotal(s);
    const order: MockOrderRecord = {
      id: randomUUID(),
      confirmationNumber: `MOCK-${randomUUID().slice(0, 8).toUpperCase()}`,
      items: [...s.cart],
      totalCents: total,
      createdAt: new Date().toISOString(),
    };
    orders.push(order);
    s.cart = [];
    s.captchaSolved = false;
    s.queuePosition = null;
    s.paymentOk = false;
    s.promoDiscountPct = 0;
    res.send(
      layout(
        'Order confirmed',
        `<div data-mock-confirmation><h1>Order confirmed — thank you!</h1>
<p>Confirmation number: <strong id="confirmation-number">${order.confirmationNumber}</strong></p>
<p>Total charged (test): <span id="confirmed-total" data-cents="${order.totalCents}">$${(order.totalCents / 100).toFixed(2)}</span></p></div>`,
      ),
    );
  });

  // ---- standalone scenario pages -----------------------------------------

  app.get('/login', (_req, res) => {
    res.send(
      layout(
        'Sign in',
        `<div data-mock-login><h1>Sign in</h1><form action="/login" method="post">
<label>Email <input name="email" type="email"></label>
<label>Password <input name="password" type="password"></label>
<button type="submit">Sign in</button></form></div>`,
      ),
    );
  });

  app.get('/rate-limit', (_req, res) => {
    res.status(429).send(layout('Slow down', `<div data-mock-rate-limit><h1>Too many requests</h1><p>Rate limit exceeded — try again later.</p></div>`));
  });

  app.get('/flaky', (_req, res) => {
    if (flakyFailuresRemaining > 0) {
      flakyFailuresRemaining -= 1;
      res.status(503).send(layout('Server error', '<h1>503 — retryable server error</h1>'));
      return;
    }
    flakyFailuresRemaining = 2;
    res.send(layout('OK', '<h1 id="flaky-ok">Recovered</h1>'));
  });

  app.get('/timeout', (_req, _res) => {
    // Never responds: simulates a network timeout. Clients must enforce their own deadline.
  });

  // ---- test admin hooks ----------------------------------------------------

  app.post('/__admin/reset', (_req, res) => {
    reset();
    res.json({ ok: true });
  });

  app.post('/__admin/availability', express.json(), (req, res) => {
    const { productId, availability } = req.body as { productId: string; availability: MockProduct['availability'] };
    const p = products.get(productId);
    if (!p) {
      res.status(404).json({ ok: false });
      return;
    }
    p.availability = availability;
    res.json({ ok: true });
  });

  app.get('/__admin/orders', (_req, res) => {
    res.json(orders);
  });

  return { app, orders, reset };
}
