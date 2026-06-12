import type { PolicyCheckedPage } from '@pokebot/browser-automation';
import type { RetailerCapabilities } from './capabilities.js';

export type Availability = 'in_stock' | 'low_stock' | 'out_of_stock' | 'unknown';

export interface ProductInfo {
  id: string;
  name: string;
  url: string;
  sku?: string;
  priceCents?: number;
  availability: Availability;
}

export interface ShippingFixture {
  fullName: string;
  address1: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

export interface PaymentFixture {
  id: string;
  cardNumber: string;
  expiry: string;
  cvc: string;
  isTestFixture: boolean;
}

export interface OrderConfirmation {
  confirmationNumber: string;
  totalCents: number;
}

/**
 * A retailer adapter declares its capabilities and implements the subset of
 * operations those capabilities cover. All page interaction flows through the
 * PolicyCheckedPage, so even a buggy or malicious adapter implementation
 * cannot execute an action the policy engine blocks.
 */
export interface RetailerAdapter {
  readonly capabilities: RetailerCapabilities;

  searchProduct(pcp: PolicyCheckedPage, keywords: string[]): Promise<ProductInfo[]>;
  openProductPage(pcp: PolicyCheckedPage, url: string): Promise<void>;
  checkAvailability(pcp: PolicyCheckedPage): Promise<Availability>;
  checkPrice(pcp: PolicyCheckedPage): Promise<number | undefined>;

  /** Optional: only meaningful when the corresponding capability is declared. */
  openCheckout?(pcp: PolicyCheckedPage): Promise<void>;
  applyPromo?(pcp: PolicyCheckedPage, code: string): Promise<void>;
  addToCart?(pcp: PolicyCheckedPage, quantity: number, product: ProductInfo): Promise<void>;
  reviewCart?(pcp: PolicyCheckedPage): Promise<{ totalCents: number }>;
  enterShipping?(pcp: PolicyCheckedPage, shipping: ShippingFixture): Promise<void>;
  enterPayment?(pcp: PolicyCheckedPage, payment: PaymentFixture): Promise<void>;
  reviewOrder?(pcp: PolicyCheckedPage): Promise<{ totalCents: number }>;
  placeOrder?(pcp: PolicyCheckedPage, expected: { totalCents: number; quantity: number }): Promise<OrderConfirmation>;
  /** Demo-only: complete a MOCK captcha/queue page (sandbox & owned modes). */
  solveMockCaptcha?(pcp: PolicyCheckedPage): Promise<void>;
  advanceMockQueue?(pcp: PolicyCheckedPage): Promise<void>;
}
