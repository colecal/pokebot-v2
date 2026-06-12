import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import {
  PolicyEngine,
  PolicyViolationError,
  type PolicyContext,
  type PolicyDecision,
  type ProposedAction,
} from '@pokebot/policy-engine';
import { Logger, MetricsRegistry } from '@pokebot/observability';

export interface PolicyCheckedPageOptions {
  page: Page;
  engine: PolicyEngine;
  /** Supplies the current policy context (mode, capabilities, spending state…). */
  contextProvider: () => PolicyContext;
  logger: Logger;
  metrics: MetricsRegistry;
  /** Directory for failure screenshots. */
  artifactsDir?: string;
}

/**
 * The ONLY sanctioned way for the agent to drive a browser. Every action is
 * declared as a ProposedAction and must clear the policy engine before the
 * underlying Playwright call runs. Blocked actions throw PolicyViolationError
 * and never touch the page.
 *
 * Deliberately absent: stealth plugins, fingerprint spoofing, proxy rotation,
 * CAPTCHA-solver integrations, hidden-iframe tricks. The constructor takes a
 * plain Playwright Page launched with default characteristics.
 */
export class PolicyCheckedPage {
  readonly page: Page;
  private readonly engine: PolicyEngine;
  private readonly contextProvider: () => PolicyContext;
  private readonly logger: Logger;
  private readonly metrics: MetricsRegistry;
  private readonly artifactsDir: string;

  constructor(opts: PolicyCheckedPageOptions) {
    this.page = opts.page;
    this.engine = opts.engine;
    this.contextProvider = opts.contextProvider;
    this.logger = opts.logger;
    this.metrics = opts.metrics;
    this.artifactsDir = opts.artifactsDir ?? 'artifacts/screenshots';
  }

  /**
   * Declare an action, clear policy, then execute it against the page.
   * On failure, captures a screenshot and rethrows.
   */
  async perform<T>(action: ProposedAction, fn: (page: Page) => Promise<T>): Promise<T> {
    const ctx = this.contextProvider();
    let decision: PolicyDecision;
    try {
      decision = this.engine.enforce(action, ctx);
    } catch (err) {
      if (err instanceof PolicyViolationError) {
        this.metrics.increment('policy_blocked_actions_total', {
          action: action.type,
          mode: ctx.mode,
          retailer: ctx.capabilities.retailer_id,
        });
        this.logger.warn('action blocked by policy', {
          trace_id: ctx.traceId,
          action: action.type,
          rule: err.decision.policy_rule_id,
          reason: err.decision.reason,
        });
      }
      throw err;
    }

    this.logger.debug('action allowed', { trace_id: ctx.traceId, action: action.type, rule: decision.policy_rule_id });
    const start = performance.now();
    try {
      const result = await fn(this.page);
      this.metrics.observe('browser_action_latency_ms', performance.now() - start, { action: action.type });
      this.metrics.increment('browser_actions_total', { action: action.type, outcome: 'ok' });
      return result;
    } catch (err) {
      this.metrics.increment('browser_actions_total', { action: action.type, outcome: 'error' });
      await this.captureFailure(action.type, ctx.traceId);
      throw err;
    }
  }

  /** Screenshot helper — itself a policy-checked observational action. */
  async screenshot(label: string): Promise<string | undefined> {
    const ctx = this.contextProvider();
    const decision = this.engine.evaluate({ type: 'take_screenshot', detail: { label } }, ctx);
    if (!decision.allowed) return undefined;
    return this.writeScreenshot(`${label}`, ctx.traceId);
  }

  private async captureFailure(actionType: string, traceId: string): Promise<void> {
    try {
      await this.writeScreenshot(`failure-${actionType}`, traceId);
    } catch {
      /* best-effort */
    }
  }

  private async writeScreenshot(label: string, traceId: string): Promise<string> {
    mkdirSync(this.artifactsDir, { recursive: true });
    const path = join(this.artifactsDir, `${traceId}-${label}-${Date.now()}.png`);
    await this.page.screenshot({ path, fullPage: false });
    this.logger.info('screenshot captured', { trace_id: traceId, path });
    return path;
  }
}
