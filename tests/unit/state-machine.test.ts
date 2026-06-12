import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_STATES,
  CheckoutStateMachine,
  InvalidTransitionError,
  SpendingTracker,
  isValidTransition,
} from '@pokebot/checkout';

describe('checkout state machine', () => {
  it('walks the full happy path', () => {
    const sm = new CheckoutStateMachine();
    const path = [
      'LOAD_WATCHLIST',
      'SELECT_RETAILER',
      'VERIFY_POLICY_MODE',
      'SEARCH_PRODUCT',
      'OPEN_PRODUCT_PAGE',
      'CHECK_AVAILABILITY',
      'VALIDATE_PRICE',
      'VALIDATE_QUANTITY',
      'ADD_TO_CART',
      'REVIEW_CART',
      'APPLY_ALLOWED_PROMOS',
      'ENTER_SHIPPING_FIXTURE',
      'ENTER_TEST_PAYMENT_FIXTURE',
      'REVIEW_ORDER',
      'PLACE_ORDER',
      'CAPTURE_CONFIRMATION',
      'SEND_NOTIFICATION',
      'RECORD_RESULT',
      'DONE',
    ] as const;
    for (const s of path) sm.transition(s);
    expect(sm.state).toBe('DONE');
    expect(sm.isTerminal).toBe(true);
    expect(sm.history.length).toBe(path.length);
  });

  it('declares all 23 required states', () => {
    expect(CHECKOUT_STATES.length).toBe(23);
    expect(CHECKOUT_STATES).toContain('BLOCKED_BY_POLICY');
    expect(CHECKOUT_STATES).toContain('NEEDS_HUMAN_ACTION');
  });

  it('rejects skipping ahead (e.g. INIT -> PLACE_ORDER)', () => {
    const sm = new CheckoutStateMachine();
    expect(() => sm.transition('PLACE_ORDER')).toThrow(InvalidTransitionError);
  });

  it('rejects PLACE_ORDER before REVIEW_ORDER', () => {
    expect(isValidTransition('ADD_TO_CART', 'PLACE_ORDER')).toBe(false);
    expect(isValidTransition('REVIEW_ORDER', 'PLACE_ORDER')).toBe(true);
  });

  it('any non-terminal state can pause for a human or abort', () => {
    for (const from of ['CHECK_AVAILABILITY', 'ADD_TO_CART', 'REVIEW_ORDER'] as const) {
      expect(isValidTransition(from, 'NEEDS_HUMAN_ACTION')).toBe(true);
      expect(isValidTransition(from, 'BLOCKED_BY_POLICY')).toBe(true);
      expect(isValidTransition(from, 'FAILED')).toBe(true);
    }
  });

  it('terminal states accept no transitions', () => {
    expect(isValidTransition('DONE', 'INIT' as never)).toBe(false);
    expect(isValidTransition('FAILED', 'NEEDS_HUMAN_ACTION')).toBe(false);
    expect(isValidTransition('BLOCKED_BY_POLICY', 'PLACE_ORDER')).toBe(false);
  });

  it('after human action only observation/recording may follow — never sensitive automation', () => {
    expect(isValidTransition('NEEDS_HUMAN_ACTION', 'CAPTURE_CONFIRMATION')).toBe(true);
    expect(isValidTransition('NEEDS_HUMAN_ACTION', 'RECORD_RESULT')).toBe(true);
    expect(isValidTransition('NEEDS_HUMAN_ACTION', 'PLACE_ORDER')).toBe(false);
    expect(isValidTransition('NEEDS_HUMAN_ACTION', 'ENTER_TEST_PAYMENT_FIXTURE')).toBe(false);
    expect(isValidTransition('NEEDS_HUMAN_ACTION', 'ADD_TO_CART')).toBe(false);
  });

  it('supports availability polling via self-loop', () => {
    expect(isValidTransition('CHECK_AVAILABILITY', 'CHECK_AVAILABILITY')).toBe(true);
  });

  it('resumes at a persisted state', () => {
    const sm = CheckoutStateMachine.resumeAt('REVIEW_CART');
    sm.transition('ENTER_SHIPPING_FIXTURE');
    expect(sm.state).toBe('ENTER_SHIPPING_FIXTURE');
  });

  it('reports transitions to the persistence hook', () => {
    const seen: string[] = [];
    const sm = new CheckoutStateMachine((c) => seen.push(c.to));
    sm.transition('LOAD_WATCHLIST');
    sm.transition('SELECT_RETAILER');
    expect(seen).toEqual(['LOAD_WATCHLIST', 'SELECT_RETAILER']);
  });
});

describe('spending tracker', () => {
  it('enforces price, quantity and cumulative spend', () => {
    const t = new SpendingTracker({ maxPriceCents: 6000, maxQuantity: 2, spendingLimitCents: 10_000 });
    expect(t.priceOk(4999)).toBe(true);
    expect(t.priceOk(6001)).toBe(false);
    expect(t.quantityOk(2)).toBe(true);
    expect(t.quantityOk(3)).toBe(false);
    t.commit(4999);
    expect(t.wouldExceed(4999)).toBe(false);
    t.commit(4999);
    expect(t.wouldExceed(100)).toBe(true);
    expect(() => t.commit(100)).toThrow(/exceed/);
    expect(t.state.spentCents).toBe(9998);
  });

  it('seeds prior spend from persistence', () => {
    const t = new SpendingTracker({ maxPriceCents: 6000, maxQuantity: 1, spendingLimitCents: 10_000 }, 9_000);
    expect(t.wouldExceed(2_000)).toBe(true);
  });
});
