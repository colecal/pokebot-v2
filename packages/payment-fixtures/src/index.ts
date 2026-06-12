import type { PaymentFixture, ShippingFixture } from '@pokebot/retailer-adapters';

/**
 * Test-only payment instruments. These are industry-standard test PANs that
 * cannot move real money. The policy engine (POL-043) refuses any payment
 * whose fixture does not declare isTestFixture unless production payment is
 * explicitly approved for an owned store.
 */

export const TEST_CARD_VISA_OK: PaymentFixture = {
  id: 'test_visa_ok',
  cardNumber: '4242424242424242',
  expiry: '12/30',
  cvc: '123',
  isTestFixture: true,
};

export const TEST_CARD_DECLINED: PaymentFixture = {
  id: 'test_visa_declined',
  cardNumber: '4000000000000002',
  expiry: '12/30',
  cvc: '123',
  isTestFixture: true,
};

export const TEST_SHIPPING: ShippingFixture = {
  fullName: 'Ash K. Tester',
  address1: '1 Pallet Town Way',
  city: 'Viridian',
  state: 'KA',
  zip: '00001',
  country: 'US',
};

const TEST_PANS = new Set([TEST_CARD_VISA_OK.cardNumber, TEST_CARD_DECLINED.cardNumber]);

export function isKnownTestPan(cardNumber: string): boolean {
  return TEST_PANS.has(cardNumber.replace(/\s/g, ''));
}

/**
 * Production payment is deliberately NOT shipped with a usable implementation.
 * Wiring a real payment method requires the operator to implement this hook,
 * set production_payment_approved in a proof-of-controlled owned-store config,
 * and pass POL-043. This is a conscious speed bump.
 */
export function loadProductionPayment(): never {
  throw new Error(
    'Production payment is not bundled. Implement a PaymentProvider for your own store and enable production_payment_approved in a verified owned-store config.',
  );
}
