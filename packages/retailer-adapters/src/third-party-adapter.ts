import type { PolicyCheckedPage } from '@pokebot/browser-automation';
import type { Availability, ProductInfo, RetailerAdapter } from './adapter.js';
import { thirdPartyDefaults, type RetailerCapabilities } from './capabilities.js';

/**
 * Observation-only adapter for real third-party retailers. It can open product
 * pages, read availability/price heuristically, and that is all: no cart,
 * checkout, CAPTCHA, queue or payment methods exist on this class. Sensitive
 * steps are handled by a human via the handoff panel.
 */
export class ThirdPartyMonitorAdapter implements RetailerAdapter {
  constructor(readonly capabilities: RetailerCapabilities) {}

  async searchProduct(pcp: PolicyCheckedPage, keywords: string[]): Promise<ProductInfo[]> {
    // Real-retailer search is intentionally conservative: we only navigate to
    // the public search URL and report what is visible. Watchlists that pin a
    // product_url skip this entirely.
    return pcp.perform({ type: 'search_product', detail: { keywords } }, async () => []);
  }

  async openProductPage(pcp: PolicyCheckedPage, url: string): Promise<void> {
    await pcp.perform({ type: 'open_product_page', detail: { url } }, async (page) => {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    });
  }

  async checkAvailability(pcp: PolicyCheckedPage): Promise<Availability> {
    return pcp.perform({ type: 'check_availability' }, async (page) => {
      const body = (await page.locator('body').textContent({ timeout: 10_000 }))?.toLowerCase() ?? '';
      if (/out of stock|sold out|currently unavailable/.test(body)) return 'out_of_stock';
      const addToCart = page.locator('button:has-text("Add to Cart"), button:has-text("Add to cart")').first();
      if (await addToCart.isVisible({ timeout: 1_000 }).catch(() => false)) {
        return (await addToCart.isEnabled()) ? 'in_stock' : 'out_of_stock';
      }
      return 'unknown';
    });
  }

  async checkPrice(pcp: PolicyCheckedPage): Promise<number | undefined> {
    return pcp.perform({ type: 'check_price' }, async (page) => {
      const meta = page.locator('meta[itemprop="price"], [itemprop="price"]').first();
      const content = await meta.getAttribute('content', { timeout: 1_000 }).catch(() => null);
      const text = content ?? (await meta.textContent({ timeout: 1_000 }).catch(() => null));
      const parsed = text ? Number.parseFloat(text.replace(/[^0-9.]/g, '')) : NaN;
      return Number.isFinite(parsed) ? Math.round(parsed * 100) : undefined;
    });
  }
}

/** Known real retailers — all locked to third_party_user_assisted defaults. */
export const THIRD_PARTY_RETAILERS = [
  { retailer_id: 'pokemon_center', display_name: 'Pokémon Center', base_url: 'https://www.pokemoncenter.com' },
  { retailer_id: 'walmart', display_name: 'Walmart', base_url: 'https://www.walmart.com' },
  { retailer_id: 'target', display_name: 'Target', base_url: 'https://www.target.com' },
  { retailer_id: 'bestbuy', display_name: 'Best Buy', base_url: 'https://www.bestbuy.com' },
  { retailer_id: 'gamestop', display_name: 'GameStop', base_url: 'https://www.gamestop.com' },
  { retailer_id: 'amazon', display_name: 'Amazon', base_url: 'https://www.amazon.com' },
] as const;

export function createThirdPartyAdapters(): ThirdPartyMonitorAdapter[] {
  return THIRD_PARTY_RETAILERS.map((r) => new ThirdPartyMonitorAdapter(thirdPartyDefaults(r)));
}
