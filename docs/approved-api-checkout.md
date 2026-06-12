# Approved-API checkout

`approved_api_autonomous` is for retailers that offer an **official commerce API** under a partner agreement — the only sanctioned way to automate purchases from a store you don't own.

## How to integrate an official commerce API

1. Obtain credentials from the retailer's partner program, with explicit scopes.
2. Implement `CommerceApiProvider` (`packages/commerce-api`):

```ts
export class MyRetailerProvider implements CommerceApiProvider {
  readonly providerId = 'my_retailer_api';
  async getProduct(id: string) { /* GET /products/:id with your credentials */ }
  async checkInventory(id: string) { /* GET /inventory/:id */ }
  async createOrder(items) { /* POST /orders — idempotency key recommended */ }
}
```

3. Declare granted scopes in the watchlist file:

```yaml
approved_api:
  provider: my_retailer_api
  granted_scopes: ["products:read", "inventory:read", "orders:create"]
items:
  - id: ...
    mode: approved_api_autonomous
    retailer_ids: [approved_api]
    sku: <the provider's product id>
```

4. Pass the provider: `createRuntime({ orchestrator: { apiProvider: new MyRetailerProvider() } })`.

## Enforcement

Every provider call goes through `ScopedCommerceClient`, which declares an `api_call` action with its `requiredScope`:

- scope not granted → `POL-030` block (the integration test proves a missing `orders:create` scope stops the order)
- `orders:create` carries `amountCents`, `quantity`, `unitPriceCents` → price (POL-040), quantity (POL-041) and spending (POL-042) limits apply
- per-retailer rate limits and circuit breakers apply exactly as in browser mode
- browser-side sensitive actions are blocked outright in API mode — purchases flow through the API or not at all

The bundled `MockCommerceApiProvider` simulates inventory, decrementing stock and declining unfulfillable orders, so the whole mode is testable offline (`tests/integration/api-mode.test.ts`).
