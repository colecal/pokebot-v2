import { DEFAULT_DENY_RULE_ID, POLICY_RULES } from './rules.js';
import type {
  DecisionSink,
  PolicyContext,
  PolicyDecision,
  PolicyRule,
  ProposedAction,
} from './types.js';

export class PolicyViolationError extends Error {
  constructor(public readonly decision: PolicyDecision) {
    super(`[${decision.policy_rule_id}] ${decision.reason}`);
    this.name = 'PolicyViolationError';
  }
}

export class PolicyEngine {
  private readonly rules: PolicyRule[];
  private readonly sinks: DecisionSink[] = [];

  constructor(rules: PolicyRule[] = POLICY_RULES) {
    this.rules = rules;
  }

  /** Register a sink that receives every decision (both allow and block). */
  onDecision(sink: DecisionSink): void {
    this.sinks.push(sink);
  }

  /**
   * Evaluate a proposed action. Every call produces a logged decision.
   * Default-deny: if no rule explicitly allows the action, it is blocked.
   */
  evaluate(action: ProposedAction, ctx: PolicyContext): PolicyDecision {
    let decision: PolicyDecision | undefined;
    for (const rule of this.rules) {
      const verdict = rule.evaluate(action, ctx);
      if (verdict) {
        decision = this.toDecision(action, ctx, rule.id, verdict);
        break;
      }
    }
    decision ??= this.toDecision(action, ctx, DEFAULT_DENY_RULE_ID, {
      allowed: false,
      reason: `No policy rule explicitly allows action "${action.type}" in mode "${ctx.mode}"; denied by default.`,
      safeAlternative: 'Hand off to a human, or run in an explicitly authorized mode.',
    });

    for (const sink of this.sinks) {
      try {
        sink(decision);
      } catch {
        // A failing sink must never turn a block into silent execution.
      }
    }
    return decision;
  }

  /** Evaluate and throw on block. Execution layers use this as the hard gate. */
  enforce(action: ProposedAction, ctx: PolicyContext): PolicyDecision {
    const decision = this.evaluate(action, ctx);
    if (!decision.allowed) throw new PolicyViolationError(decision);
    return decision;
  }

  private toDecision(
    action: ProposedAction,
    ctx: PolicyContext,
    ruleId: string,
    verdict: { allowed: boolean; reason: string; safeAlternative?: string },
  ): PolicyDecision {
    return {
      timestamp: new Date().toISOString(),
      trace_id: ctx.traceId,
      mode: ctx.mode,
      retailer_id: ctx.capabilities.retailer_id,
      attempted_action: action.type,
      allowed: verdict.allowed,
      policy_rule_id: ruleId,
      reason: verdict.reason,
      recommended_safe_alternative: verdict.safeAlternative,
      detail: action.detail,
    };
  }
}
