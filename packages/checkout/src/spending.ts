import type { SpendingState } from '@pokebot/policy-engine';

/**
 * Tracks cumulative spend against watchlist limits. The policy engine performs
 * the authoritative check (POL-040/041/042); this tracker supplies it with
 * accurate spent totals and provides early, cheap pre-checks.
 */
export class SpendingTracker {
  private spentCents: number;

  constructor(
    private readonly limits: { maxPriceCents: number; maxQuantity: number; spendingLimitCents: number },
    initialSpentCents = 0,
  ) {
    this.spentCents = initialSpentCents;
  }

  get state(): SpendingState {
    return {
      spentCents: this.spentCents,
      spendingLimitCents: this.limits.spendingLimitCents,
      maxPriceCents: this.limits.maxPriceCents,
      maxQuantity: this.limits.maxQuantity,
    };
  }

  wouldExceed(amountCents: number): boolean {
    return this.spentCents + amountCents > this.limits.spendingLimitCents;
  }

  priceOk(unitPriceCents: number): boolean {
    return unitPriceCents <= this.limits.maxPriceCents;
  }

  quantityOk(quantity: number): boolean {
    return quantity <= this.limits.maxQuantity;
  }

  /** Record a completed order. Throws if it would breach the limit — callers must pre-check. */
  commit(amountCents: number): void {
    if (this.wouldExceed(amountCents)) {
      throw new Error(
        `Spend commit of ${amountCents}¢ would exceed limit (${this.spentCents}¢ spent of ${this.limits.spendingLimitCents}¢)`,
      );
    }
    this.spentCents += amountCents;
  }
}
