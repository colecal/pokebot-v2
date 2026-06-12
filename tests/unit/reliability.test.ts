import { describe, expect, it } from 'vitest';
import {
  CircuitBreaker,
  RateLimiter,
  RetryBudgetExhaustedError,
  backoffDelayMs,
  verifyProofOfControl,
  withRetries,
} from '@pokebot/agent-orchestrator';
import { PolicyViolationError } from '@pokebot/policy-engine';

describe('backoff with jitter', () => {
  it('stays within the exponential envelope', () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      for (let i = 0; i < 20; i++) {
        const d = backoffDelayMs(attempt, 100, 5_000);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(Math.min(5_000, 100 * 2 ** attempt));
      }
    }
  });
});

describe('retry budget', () => {
  it('retries transient failures then succeeds', async () => {
    let calls = 0;
    const result = await withRetries(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error('transient');
        return 'ok';
      },
      { budget: 3, baseMs: 1, capMs: 2 },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('throws RetryBudgetExhaustedError after the budget', async () => {
    await expect(
      withRetries(async () => Promise.reject(new Error('always')), { budget: 2, baseMs: 1, capMs: 2 }),
    ).rejects.toThrow(RetryBudgetExhaustedError);
  });

  it('never retries policy violations', async () => {
    let calls = 0;
    const violation = new PolicyViolationError({
      timestamp: '',
      trace_id: 't',
      mode: 'third_party_user_assisted',
      retailer_id: 'amazon',
      attempted_action: 'place_order',
      allowed: false,
      policy_rule_id: 'POL-010-assisted-mode-human-required',
      reason: 'no',
    });
    await expect(
      withRetries(
        async () => {
          calls += 1;
          throw violation;
        },
        { budget: 5, baseMs: 1, retryable: (e) => !(e instanceof PolicyViolationError) },
      ),
    ).rejects.toBe(violation);
    expect(calls).toBe(1);
  });
});

describe('rate limiter', () => {
  it('allows bursts then throttles', () => {
    const rl = new RateLimiter(60, 2);
    expect(rl.tryAcquire()).toBe(true);
    expect(rl.tryAcquire()).toBe(true);
    expect(rl.tryAcquire()).toBe(false);
  });
});

describe('circuit breaker', () => {
  it('opens after consecutive failures and half-opens after cooldown', async () => {
    const cb = new CircuitBreaker(2, 30);
    expect(cb.canExecute()).toBe(true);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.state).toBe('open');
    expect(cb.canExecute()).toBe(false);
    await new Promise((r) => setTimeout(r, 40));
    expect(cb.state).toBe('half_open');
    expect(cb.canExecute()).toBe(true);
    cb.recordSuccess();
    expect(cb.state).toBe('closed');
  });
});

describe('proof of control', () => {
  const config = {
    domains: ['shop.mystore.test'],
    proof_of_control: { method: 'env_token' as const, env_var: 'TEST_POC_TOKEN', expected_token_sha256: undefined as string | undefined },
    production_payment_approved: false,
  };

  it('fails without the env token', () => {
    expect(verifyProofOfControl(config, {}).verified).toBe(false);
  });

  it('verifies with the env token present', () => {
    const poc = verifyProofOfControl(config, { TEST_POC_TOKEN: 'secret' });
    expect(poc.verified).toBe(true);
    expect(poc.allowlistedDomains).toEqual(['shop.mystore.test']);
  });

  it('pins the token hash when configured', () => {
    // sha256("test")
    const pinned = {
      ...config,
      proof_of_control: { ...config.proof_of_control, expected_token_sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' },
    };
    expect(verifyProofOfControl(pinned, { TEST_POC_TOKEN: 'wrong' }).verified).toBe(false);
    expect(verifyProofOfControl(pinned, { TEST_POC_TOKEN: 'test' }).verified).toBe(true);
  });

  it('is unverified when no owned-store config exists', () => {
    expect(verifyProofOfControl(undefined).verified).toBe(false);
  });
});
