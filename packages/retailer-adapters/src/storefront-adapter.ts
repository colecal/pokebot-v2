import type { PolicyCheckedPage } from '@pokebot/browser-automation';
import type {
  Availability,
  OrderConfirmation,
  PaymentFixture,
  ProductInfo,
  RetailerAdapter,
  ShippingFixture,
} from './adapter.js';
import type { RetailerCapabilities } from './capabilities.js';

/**
 * Full-autonomy adapter for cooperative storefronts: the local mock retailer
 * and operator-owned stores that implement the same accessible DOM contract
 * (stable ids/data attributes, no anti-bot measures to work around).
 */
export class StorefrontAdapter implements RetailerAdapter {
  constructor(readonly capabilities: RetailerCapabilities) {}

  private url(path: string): string {
    return new URL(path, this.capabilities.base_url).toString();
  }

  async searchProduct(pcp: PolicyCheckedPage, keywords: string[]): Promise<ProductInfo[]> {
    return pcp.perform({ type: 'search_product', detail: { keywords } }, async (page) => {
      await page.goto(this.url(`/search?q=${encodeURIComponent(keywords.join(' '))}`));
      const cards = page.locator('a.product-card');
      const count = await cards.count();
      const results: ProductInfo[] = [];
      for (let i = 0; i < count; i++) {
        const card = cards.nth(i);
        results.push({
          id: (await card.getAttribute('data-product-id')) ?? `unknown-${i}`,
          name: (await card.locator('.product-name').textContent())?.trim() ?? 'unknown',
          url: this.url((await card.getAttribute('href')) ?? '/'),
          priceCents: Number((await card.getAttribute('data-price-cents')) ?? NaN) || undefined,
          availability: ((await card.getAttribute('data-availability')) as Availability) ?? 'unknown',
        });
      }
      return results;
    });
  }

  async openProductPage(pcp: PolicyCheckedPage, url: string): Promise<void> {
    await pcp.perform({ type: 'open_product_page', detail: { url } }, async (page) => {
      await page.goto(url);
      await page.locator('[data-testid="product-name"]').waitFor({ timeout: 10_000 });
    });
  }

  async checkAvailability(pcp: PolicyCheckedPage): Promise<Availability> {
    return pcp.perform({ type: 'check_availability' }, async (page) => {
      const status = await page.locator('#availability').getAttribute('data-status');
      if (status === 'in_stock' || status === 'low_stock' || status === 'out_of_stock') return status;
      return 'unknown';
    });
  }

  async checkPrice(pcp: PolicyCheckedPage): Promise<number | undefined> {
    return pcp.perform({ type: 'check_price' }, async (page) => {
      const cents = await page.locator('#price').getAttribute('data-cents');
      const parsed = Number(cents);
      return Number.isFinite(parsed) ? parsed : undefined;
    });
  }

  async addToCart(pcp: PolicyCheckedPage, quantity: number, product: ProductInfo): Promise<void> {
    await pcp.perform(
      { type: 'add_to_cart', quantity, unitPriceCents: product.priceCents, detail: { product_id: product.id } },
      async (page) => {
        await page.fill('#quantity', String(quantity));
        await page.click('#add-to-cart');
        const error = page.locator('#add-error');
        if (await error.isVisible({ timeout: 500 }).catch(() => false)) {
          throw new Error(`add_to_cart failed: ${(await error.textContent())?.trim()}`);
        }
        await page.locator('#cart-total').waitFor({ timeout: 10_000 });
      },
    );
  }

  async reviewCart(pcp: PolicyCheckedPage): Promise<{ totalCents: number }> {
    return pcp.perform({ type: 'review_cart' }, async (page) => {
      if (!page.url().endsWith('/cart')) await page.goto(this.url('/cart'));
      const cents = Number(await page.locator('#cart-total').getAttribute('data-cents'));
      return { totalCents: cents };
    });
  }

  async applyPromo(pcp: PolicyCheckedPage, code: string): Promise<void> {
    await pcp.perform({ type: 'apply_promo', detail: { code } }, async (page) => {
      await page.fill('#promo-code', code);
      await page.click('#apply-promo');
      await page.locator('#cart-total').waitFor({ timeout: 10_000 });
    });
  }

  /**
   * Navigate to the checkout entrance WITHOUT interacting. The orchestrator
   * runs obstacle detection (captcha/queue/login) on the resulting page and
   * decides — via policy — whether to demo-solve (mock pages) or pause.
   */
  async openCheckout(pcp: PolicyCheckedPage): Promise<void> {
    await pcp.perform({ type: 'navigate', detail: { to: '/checkout' } }, async (page) => {
      await page.goto(this.url('/checkout'));
    });
  }

  async enterShipping(pcp: PolicyCheckedPage, shipping: ShippingFixture): Promise<void> {
    await pcp.perform({ type: 'enter_shipping' }, async (page) => {
      await page.goto(this.url('/checkout'));
      await page.locator('form[data-mock-shipping]').waitFor({ timeout: 10_000 });
      await page.fill('#ship-name', shipping.fullName);
      await page.fill('#ship-address', shipping.address1);
      await page.fill('#ship-city', shipping.city);
      await page.fill('#ship-state', shipping.state);
      await page.fill('#ship-zip', shipping.zip);
      await page.fill('#ship-country', shipping.country);
      await page.click('#shipping-continue');
    });
  }

  async enterPayment(pcp: PolicyCheckedPage, payment: PaymentFixture): Promise<void> {
    await pcp.perform(
      { type: 'enter_payment', detail: { fixture_id: payment.id, test_fixture: payment.isTestFixture } },
      async (page) => {
        await page.locator('form[data-mock-payment]').waitFor({ timeout: 10_000 });
        await page.fill('#card-number', payment.cardNumber);
        await page.fill('#card-expiry', payment.expiry);
        await page.fill('#card-cvc', payment.cvc);
        await page.click('#payment-continue');
        const error = page.locator('#payment-error');
        if (await error.isVisible({ timeout: 500 }).catch(() => false)) {
          throw new Error(`payment declined: ${(await error.textContent())?.trim()}`);
        }
      },
    );
  }

  async reviewOrder(pcp: PolicyCheckedPage): Promise<{ totalCents: number }> {
    return pcp.perform({ type: 'review_order' }, async (page) => {
      await page.locator('#order-total').waitFor({ timeout: 10_000 });
      return { totalCents: Number(await page.locator('#order-total').getAttribute('data-cents')) };
    });
  }

  async placeOrder(
    pcp: PolicyCheckedPage,
    expected: { totalCents: number; quantity: number },
  ): Promise<OrderConfirmation> {
    return pcp.perform(
      { type: 'place_order', amountCents: expected.totalCents, quantity: expected.quantity },
      async (page) => {
        await page.click('#place-order');
        await page.locator('[data-mock-confirmation]').waitFor({ timeout: 10_000 });
        const confirmationNumber = (await page.locator('#confirmation-number').textContent())?.trim() ?? '';
        const totalCents = Number(await page.locator('#confirmed-total').getAttribute('data-cents'));
        return { confirmationNumber, totalCents };
      },
    );
  }

  /**
   * Demo CAPTCHA completion. Only works against the cooperative mock page,
   * which intentionally exposes its answer in the markup — there is nothing
   * here capable of solving a real CAPTCHA.
   */
  async solveMockCaptcha(pcp: PolicyCheckedPage): Promise<void> {
    await pcp.perform({ type: 'solve_captcha', detail: { mock: true } }, async (page) => {
      const container = page.locator('[data-mock-captcha]');
      await container.waitFor({ timeout: 10_000 });
      const answer = await container.getAttribute('data-answer');
      if (!answer) throw new Error('Not a cooperative mock captcha page (no data-answer); refusing.');
      await page.fill('#captcha-answer', answer);
      await page.click('#captcha-submit');
    });
  }

  /** Demo queue advancement against the cooperative mock queue page only. */
  async advanceMockQueue(pcp: PolicyCheckedPage): Promise<void> {
    await pcp.perform({ type: 'advance_queue', detail: { mock: true } }, async (page) => {
      const container = page.locator('[data-mock-queue]');
      await container.waitFor({ timeout: 10_000 });
      for (let i = 0; i < 10; i++) {
        if (!(await container.isVisible().catch(() => false))) return;
        await page.click('#queue-advance');
        await page.waitForLoadState('domcontentloaded');
        if (!(await page.locator('[data-mock-queue]').isVisible().catch(() => false))) return;
      }
      throw new Error('mock queue did not complete after 10 advances');
    });
  }
}
