import type { RetailerAdapter } from './adapter.js';
import { validateCapabilities } from './capabilities.js';

export class AdapterValidationError extends Error {
  constructor(public readonly errors: string[]) {
    super(`Adapter capability validation failed:\n- ${errors.join('\n- ')}`);
    this.name = 'AdapterValidationError';
  }
}

/**
 * Registry of available adapters. Registration validates capability
 * declarations — a third-party adapter claiming checkout/payment/CAPTCHA/queue
 * autonomy is rejected outright, before the policy engine ever sees it.
 */
export class AdapterRegistry {
  private adapters = new Map<string, RetailerAdapter>();

  register(adapter: RetailerAdapter): void {
    const errors = validateCapabilities(adapter.capabilities);
    if (errors.length > 0) throw new AdapterValidationError(errors);
    this.adapters.set(adapter.capabilities.retailer_id, adapter);
  }

  get(retailerId: string): RetailerAdapter {
    const adapter = this.adapters.get(retailerId);
    if (!adapter) throw new Error(`No adapter registered for retailer "${retailerId}"`);
    return adapter;
  }

  has(retailerId: string): boolean {
    return this.adapters.has(retailerId);
  }

  list(): RetailerAdapter[] {
    return [...this.adapters.values()];
  }
}
