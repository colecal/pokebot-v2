export const CHECKOUT_STATES = [
  'INIT',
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
  'FAILED',
  'BLOCKED_BY_POLICY',
  'NEEDS_HUMAN_ACTION',
] as const;

export type CheckoutState = (typeof CHECKOUT_STATES)[number];

export const TERMINAL_STATES: readonly CheckoutState[] = ['DONE', 'FAILED', 'BLOCKED_BY_POLICY'];

/** Forward transitions of the happy path plus sanctioned detours. */
const FORWARD: Partial<Record<CheckoutState, CheckoutState[]>> = {
  INIT: ['LOAD_WATCHLIST'],
  LOAD_WATCHLIST: ['SELECT_RETAILER'],
  SELECT_RETAILER: ['VERIFY_POLICY_MODE'],
  VERIFY_POLICY_MODE: ['SEARCH_PRODUCT', 'OPEN_PRODUCT_PAGE'], // direct product_url skips search
  SEARCH_PRODUCT: ['OPEN_PRODUCT_PAGE'],
  OPEN_PRODUCT_PAGE: ['CHECK_AVAILABILITY'],
  CHECK_AVAILABILITY: ['CHECK_AVAILABILITY', 'VALIDATE_PRICE', 'SEND_NOTIFICATION'], // self-loop = polling; notify on OOS
  VALIDATE_PRICE: ['VALIDATE_QUANTITY', 'SEND_NOTIFICATION'], // notify when price exceeds the limit
  VALIDATE_QUANTITY: ['ADD_TO_CART', 'SEND_NOTIFICATION'], // assisted mode stops at notify
  ADD_TO_CART: ['REVIEW_CART'],
  REVIEW_CART: ['APPLY_ALLOWED_PROMOS', 'ENTER_SHIPPING_FIXTURE'],
  APPLY_ALLOWED_PROMOS: ['ENTER_SHIPPING_FIXTURE'],
  ENTER_SHIPPING_FIXTURE: ['ENTER_TEST_PAYMENT_FIXTURE'],
  ENTER_TEST_PAYMENT_FIXTURE: ['REVIEW_ORDER'],
  REVIEW_ORDER: ['PLACE_ORDER'],
  PLACE_ORDER: ['CAPTURE_CONFIRMATION'],
  CAPTURE_CONFIRMATION: ['SEND_NOTIFICATION'],
  SEND_NOTIFICATION: ['RECORD_RESULT'],
  RECORD_RESULT: ['DONE'],
  // After a human completes a sensitive step, the agent may only observe the
  // outcome and record it — never resume sensitive automation.
  NEEDS_HUMAN_ACTION: ['CAPTURE_CONFIRMATION', 'SEND_NOTIFICATION', 'RECORD_RESULT'],
};

export class InvalidTransitionError extends Error {
  constructor(from: CheckoutState, to: CheckoutState) {
    super(`Invalid checkout transition ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export function isValidTransition(from: CheckoutState, to: CheckoutState): boolean {
  if (TERMINAL_STATES.includes(from)) return false;
  // Any non-terminal state may abort to FAILED / BLOCKED_BY_POLICY, or pause
  // for a human.
  if (to === 'FAILED' || to === 'BLOCKED_BY_POLICY' || to === 'NEEDS_HUMAN_ACTION') return true;
  return FORWARD[from]?.includes(to) ?? false;
}

export interface StateChange {
  from: CheckoutState;
  to: CheckoutState;
  at: string;
  note?: string;
}

/**
 * Resumable checkout state machine. Every transition is validated against the
 * table above and reported to the persistence hook, so a crashed run can be
 * reconstructed and resumed from its last recorded state.
 */
export class CheckoutStateMachine {
  private current: CheckoutState;
  readonly history: StateChange[] = [];

  constructor(
    private readonly onTransition?: (change: StateChange) => void,
    initial: CheckoutState = 'INIT',
  ) {
    this.current = initial;
  }

  get state(): CheckoutState {
    return this.current;
  }

  get isTerminal(): boolean {
    return TERMINAL_STATES.includes(this.current);
  }

  transition(to: CheckoutState, note?: string): void {
    if (!isValidTransition(this.current, to)) throw new InvalidTransitionError(this.current, to);
    const change: StateChange = { from: this.current, to, at: new Date().toISOString(), note };
    this.current = to;
    this.history.push(change);
    this.onTransition?.(change);
  }

  /** Rebuild a machine at a persisted state (crash recovery). */
  static resumeAt(state: CheckoutState, onTransition?: (change: StateChange) => void): CheckoutStateMachine {
    return new CheckoutStateMachine(onTransition, state);
  }
}
