/** Exponential backoff with full jitter. */
export function backoffDelayMs(attempt: number, baseMs = 250, capMs = 30_000): number {
  const exp = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.floor(Math.random() * exp);
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class RetryBudgetExhaustedError extends Error {
  constructor(public readonly attempts: number, public readonly lastError: unknown) {
    super(`Retry budget exhausted after ${attempts} attempts: ${String(lastError)}`);
    this.name = 'RetryBudgetExhaustedError';
  }
}

export interface RetryOptions {
  budget: number;
  baseMs?: number;
  capMs?: number;
  /** Return false to stop retrying (e.g. policy violations are never retried). */
  retryable?: (err: unknown) => boolean;
  onRetry?: (attempt: number, err: unknown) => void;
}

export async function withRetries<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= opts.budget; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (opts.retryable && !opts.retryable(err)) throw err;
      if (attempt === opts.budget) break;
      opts.onRetry?.(attempt + 1, err);
      await sleep(backoffDelayMs(attempt, opts.baseMs, opts.capMs));
    }
  }
  throw new RetryBudgetExhaustedError(opts.budget + 1, lastErr);
}

/** Token-bucket rate limiter (per retailer). */
export class RateLimiter {
  private tokens: number;
  private lastRefill = Date.now();

  constructor(
    private readonly ratePerMinute: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
  }

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.lastRefill) / 60_000) * this.ratePerMinute);
    this.lastRefill = now;
  }

  tryAcquire(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  async acquire(): Promise<void> {
    while (!this.tryAcquire()) {
      await sleep(Math.max(50, 60_000 / this.ratePerMinute / 4));
    }
  }
}

export type CircuitState = 'closed' | 'open' | 'half_open';

/** Simple circuit breaker: opens after N consecutive failures, half-opens after a cooldown. */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private circuit: CircuitState = 'closed';

  constructor(
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 30_000,
  ) {}

  get state(): CircuitState {
    if (this.circuit === 'open' && Date.now() - this.openedAt >= this.cooldownMs) this.circuit = 'half_open';
    return this.circuit;
  }

  canExecute(): boolean {
    return this.state !== 'open';
  }

  recordSuccess(): void {
    this.failures = 0;
    this.circuit = 'closed';
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.failures >= this.failureThreshold || this.circuit === 'half_open') {
      this.circuit = 'open';
      this.openedAt = Date.now();
    }
  }
}
