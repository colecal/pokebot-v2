import { describe, expect, it } from 'vitest';
import {
  AdapterRegistry,
  AdapterValidationError,
  StorefrontAdapter,
  ThirdPartyMonitorAdapter,
  createMockPokeMallAdapter,
  createOwnedStoreAdapter,
  createThirdPartyAdapters,
  thirdPartyDefaults,
  validateCapabilities,
} from '@pokebot/retailer-adapters';

describe('third-party capability defaults', () => {
  const caps = thirdPartyDefaults({ retailer_id: 'target', display_name: 'Target', base_url: 'https://www.target.com' });

  it('defaults every sensitive capability to off and every human gate to on', () => {
    expect(caps.checkout_supported).toBe(false);
    expect(caps.payment_supported).toBe(false);
    expect(caps.final_purchase_supported).toBe(false);
    expect(caps.captcha_solve_supported).toBe(false);
    expect(caps.queue_advance_supported).toBe(false);
    expect(caps.add_to_cart_supported).toBe(false);
    expect(caps.requires_human_for_login).toBe(true);
    expect(caps.requires_human_for_captcha).toBe(true);
    expect(caps.requires_human_for_payment).toBe(true);
    expect(caps.requires_human_for_final_purchase).toBe(true);
    expect(caps.allowed_modes).toEqual(['third_party_user_assisted']);
  });

  it('keeps detection (not solving) available', () => {
    expect(caps.captcha_detect_supported).toBe(true);
    expect(caps.queue_detect_supported).toBe(true);
  });

  it('sets polite polling and rate limits', () => {
    expect(caps.min_poll_interval_ms).toBeGreaterThanOrEqual(60_000);
    expect(caps.rate_limit_policy.requests_per_minute).toBeLessThanOrEqual(2);
  });
});

describe('registry enforcement', () => {
  it('registers all bundled adapters', () => {
    const registry = new AdapterRegistry();
    registry.register(createMockPokeMallAdapter());
    for (const a of createThirdPartyAdapters()) registry.register(a);
    expect(registry.list().length).toBe(7);
    expect(registry.has('amazon')).toBe(true);
    expect(registry.has('pokemon_center')).toBe(true);
  });

  it('rejects a third-party adapter that claims checkout autonomy', () => {
    const forged = thirdPartyDefaults({ retailer_id: 'walmart', display_name: 'Walmart', base_url: 'https://www.walmart.com' });
    forged.checkout_supported = true;
    forged.payment_supported = true;
    forged.final_purchase_supported = true;
    const registry = new AdapterRegistry();
    expect(() => registry.register(new ThirdPartyMonitorAdapter(forged))).toThrow(AdapterValidationError);
  });

  it('rejects a third-party adapter that claims captcha/queue autonomy', () => {
    const forged = thirdPartyDefaults({ retailer_id: 'bestbuy', display_name: 'Best Buy', base_url: 'https://www.bestbuy.com' });
    forged.captcha_solve_supported = true;
    forged.queue_advance_supported = true;
    expect(validateCapabilities(forged).length).toBeGreaterThan(0);
  });

  it('rejects a third-party adapter that grants autonomous modes', () => {
    const forged = thirdPartyDefaults({ retailer_id: 'gamestop', display_name: 'GameStop', base_url: 'https://www.gamestop.com' });
    forged.allowed_modes = ['sandbox_autonomous', 'third_party_user_assisted'];
    expect(validateCapabilities(forged).some((e) => e.includes('third_party_user_assisted'))).toBe(true);
  });

  it('rejects a third-party adapter that disables human gates', () => {
    const forged = thirdPartyDefaults({ retailer_id: 'amazon', display_name: 'Amazon', base_url: 'https://www.amazon.com' });
    forged.requires_human_for_payment = false;
    expect(validateCapabilities(forged).length).toBeGreaterThan(0);
  });

  it('accepts owned-store adapters and mock adapters', () => {
    const registry = new AdapterRegistry();
    registry.register(createOwnedStoreAdapter({ retailer_id: 'my_store', display_name: 'My Store', base_url: 'https://shop.mystore.test' }));
    expect(registry.get('my_store')).toBeInstanceOf(StorefrontAdapter);
  });
});
