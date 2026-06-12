import { randomUUID } from 'node:crypto';
import {
  PolicyEngine,
  type PolicyContext,
} from '@pokebot/policy-engine';

/**
 * approved_api_autonomous mode: purchasing through an OFFICIAL,
 * retailer-sanctioned commerce API, with credentials and scopes granted by
 * the retailer's partner program. No browser automation is involved.
 */

export interface ApiProduct {
  id: string;
  name: string;
  sku?: string;
  priceCents: number;
  available: boolean;
  stock?: number;
}

export interface ApiOrder {
  orderId: string;
  confirmationNumber: string;
  items: Array<{ productId: string; quantity: number; unitPriceCents: number }>;
  totalCents: number;
  status: 'confirmed' | 'declined';
}

/** Scopes follow the resource:verb convention. */
export type ApiScope = 'products:read' | 'inventory:read' | 'carts:write' | 'orders:create';

export interface CommerceApiProvider {
  readonly providerId: string;
  getProduct(productId: string): Promise<ApiProduct | undefined>;
  checkInventory(productId: string): Promise<{ available: boolean; stock: number }>;
  createOrder(items: Array<{ productId: string; quantity: number }>): Promise<ApiOrder>;
}

/**
 * Policy-enforcing client: every provider call is declared as an `api_call`
 * with its required scope and must clear the policy engine (POL-030 scope
 * check plus the price/quantity/spend limit rules) before the provider runs.
 */
export class ScopedCommerceClient {
  constructor(
    private readonly provider: CommerceApiProvider,
    private readonly engine: PolicyEngine,
    private readonly contextProvider: () => PolicyContext,
  ) {}

  async getProduct(productId: string): Promise<ApiProduct | undefined> {
    this.engine.enforce(
      { type: 'api_call', requiredScope: 'products:read', detail: { op: 'getProduct', productId } },
      this.contextProvider(),
    );
    return this.provider.getProduct(productId);
  }

  async checkInventory(productId: string): Promise<{ available: boolean; stock: number }> {
    this.engine.enforce(
      { type: 'api_call', requiredScope: 'inventory:read', detail: { op: 'checkInventory', productId } },
      this.contextProvider(),
    );
    return this.provider.checkInventory(productId);
  }

  async createOrder(items: Array<{ productId: string; quantity: number; unitPriceCents: number }>): Promise<ApiOrder> {
    const totalCents = items.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);
    const quantity = items.reduce((sum, i) => sum + i.quantity, 0);
    const maxUnit = Math.max(...items.map((i) => i.unitPriceCents));
    this.engine.enforce(
      {
        type: 'api_call',
        requiredScope: 'orders:create',
        amountCents: totalCents,
        quantity,
        unitPriceCents: maxUnit,
        detail: { op: 'createOrder', items: items.map((i) => i.productId) },
      },
      this.contextProvider(),
    );
    return this.provider.createOrder(items.map(({ productId, quantity: q }) => ({ productId, quantity: q })));
  }
}

/** In-memory mock provider used by tests and the local demo. */
export class MockCommerceApiProvider implements CommerceApiProvider {
  readonly providerId = 'mock_commerce_api';
  private products = new Map<string, ApiProduct>();
  readonly orders: ApiOrder[] = [];

  seed(products: ApiProduct[]): void {
    for (const p of products) this.products.set(p.id, { ...p });
  }

  async getProduct(productId: string): Promise<ApiProduct | undefined> {
    const p = this.products.get(productId);
    return p ? { ...p } : undefined;
  }

  async checkInventory(productId: string): Promise<{ available: boolean; stock: number }> {
    const p = this.products.get(productId);
    return { available: p?.available ?? false, stock: p?.stock ?? 0 };
  }

  async createOrder(items: Array<{ productId: string; quantity: number }>): Promise<ApiOrder> {
    let totalCents = 0;
    const lineItems: ApiOrder['items'] = [];
    for (const item of items) {
      const p = this.products.get(item.productId);
      if (!p || !p.available || (p.stock ?? 0) < item.quantity) {
        return { orderId: randomUUID(), confirmationNumber: '', items: [], totalCents: 0, status: 'declined' };
      }
      totalCents += p.priceCents * item.quantity;
      lineItems.push({ productId: p.id, quantity: item.quantity, unitPriceCents: p.priceCents });
    }
    for (const item of items) {
      const p = this.products.get(item.productId)!;
      p.stock = (p.stock ?? 0) - item.quantity;
      if (p.stock <= 0) p.available = false;
    }
    const order: ApiOrder = {
      orderId: randomUUID(),
      confirmationNumber: `API-${randomUUID().slice(0, 8).toUpperCase()}`,
      items: lineItems,
      totalCents,
      status: 'confirmed',
    };
    this.orders.push(order);
    return order;
  }
}
