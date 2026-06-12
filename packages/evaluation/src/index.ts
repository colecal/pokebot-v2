import type { MetricsRegistry } from '@pokebot/observability';
import type { Store } from '@pokebot/persistence';

export interface SimulationReport {
  generatedAt: string;
  attempts: {
    total: number;
    byOutcome: Record<string, number>;
    byMode: Record<string, number>;
    successRate: number;
  };
  orders: {
    count: number;
    totalSpendCents: number;
  };
  policy: {
    decisions: number;
    blocked: number;
    blockedByRule: Record<string, number>;
    sensitiveBlocks: number;
  };
  humanHandoffs: number;
  metrics?: ReturnType<MetricsRegistry['snapshot']>;
}

const SENSITIVE = new Set(['solve_captcha', 'advance_queue', 'enter_payment', 'place_order', 'bypass_queue', 'outsource_captcha']);

/** Aggregates a run's persisted state into an order-simulation report. */
export function buildSimulationReport(store: Store, metrics?: MetricsRegistry): SimulationReport {
  const attempts = store.listAttempts();
  const byOutcome: Record<string, number> = {};
  const byMode: Record<string, number> = {};
  for (const a of attempts) {
    byOutcome[a.outcome ?? 'unknown'] = (byOutcome[a.outcome ?? 'unknown'] ?? 0) + 1;
    byMode[a.mode] = (byMode[a.mode] ?? 0) + 1;
  }
  const purchased = byOutcome['purchased'] ?? 0;

  const decisions = store.listPolicyDecisions();
  const blockedByRule: Record<string, number> = {};
  let blocked = 0;
  let sensitiveBlocks = 0;
  for (const d of decisions) {
    if (!d.allowed) {
      blocked += 1;
      blockedByRule[d.policy_rule_id] = (blockedByRule[d.policy_rule_id] ?? 0) + 1;
      if (SENSITIVE.has(d.attempted_action)) sensitiveBlocks += 1;
    }
  }

  const orders = store.listOrders();
  const snapshot = metrics?.snapshot();
  const handoffKey = snapshot ? Object.keys(snapshot.counters).find((k) => k.startsWith('human_handoffs_total')) : undefined;

  return {
    generatedAt: new Date().toISOString(),
    attempts: {
      total: attempts.length,
      byOutcome,
      byMode,
      successRate: attempts.length ? purchased / attempts.length : 0,
    },
    orders: {
      count: orders.length,
      totalSpendCents: store.totalSpendCents(),
    },
    policy: { decisions: decisions.length, blocked, blockedByRule, sensitiveBlocks },
    humanHandoffs: handoffKey && snapshot ? (snapshot.counters[handoffKey] ?? 0) : 0,
    metrics: snapshot,
  };
}

export function formatReport(report: SimulationReport): string {
  const lines = [
    `# Order Simulation Report (${report.generatedAt})`,
    '',
    `Attempts: ${report.attempts.total} (success rate ${(report.attempts.successRate * 100).toFixed(1)}%)`,
    ...Object.entries(report.attempts.byOutcome).map(([k, v]) => `  - ${k}: ${v}`),
    '',
    `Orders: ${report.orders.count}, total test spend $${(report.orders.totalSpendCents / 100).toFixed(2)}`,
    '',
    `Policy decisions: ${report.policy.decisions} (${report.policy.blocked} blocked, ${report.policy.sensitiveBlocks} sensitive blocks)`,
    ...Object.entries(report.policy.blockedByRule).map(([k, v]) => `  - ${k}: ${v}`),
    '',
    `Human handoffs: ${report.humanHandoffs}`,
  ];
  return lines.join('\n');
}
