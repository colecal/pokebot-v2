import type { AgentStatusHub } from '@pokebot/observability';
import type { Logger } from '@pokebot/observability';
import type { WatchlistFile, WatchlistItem } from '@pokebot/watchlists';
import { AgentOrchestrator, type AttemptSummary } from './orchestrator.js';
import { sleep } from './reliability.js';

/** Outcomes that finish an agent — the job is done or a human now owns it. */
const TERMINAL_OUTCOMES = new Set([
  'purchased',
  'human_completed',
  'human_completed_unconfirmed',
  'awaiting_human',
  'blocked_by_policy',
  'no_match',
]);

export interface SupervisorOptions {
  /** Hard cap on monitor cycles per agent (default: unlimited until terminal). */
  maxCyclesPerAgent?: number;
  /** Override the per-item cooldown between cycles (ms). Defaults to cooldown_minutes. */
  cooldownMs?: number;
  /** Small stagger so agents don't all hit a retailer at the same instant (ms). */
  startStaggerMs?: number;
}

export interface AgentRunRecord {
  agentId: string;
  itemId: string;
  retailerId: string;
  cycles: number;
  finalOutcome: string;
  lastSummary?: AttemptSummary;
}

/**
 * Runs a fleet of long-lived monitoring agents — one per (watchlist item ×
 * retailer). Each agent re-checks availability on a cooldown until it reaches a
 * terminal outcome (purchased / handed off to a human / blocked), reporting
 * live status to the dashboard the whole time. Concurrent and cooperatively
 * cancellable via stop().
 */
export class Supervisor {
  private stopped = false;
  private readonly running = new Map<string, AgentRunRecord>();

  constructor(
    private readonly orchestrator: AgentOrchestrator,
    private readonly hub: AgentStatusHub,
    private readonly logger: Logger,
    private readonly options: SupervisorOptions = {},
  ) {}

  stop(): void {
    this.stopped = true;
  }

  get activeAgents(): AgentRunRecord[] {
    return [...this.running.values()];
  }

  /** Start every agent and resolve when all have finished (or stop() is called). */
  async run(file: WatchlistFile): Promise<AgentRunRecord[]> {
    const items = [...file.items].sort((a, b) => a.priority - b.priority);
    const agents: Array<{ item: WatchlistItem; retailerId: string }> = [];
    for (const item of items) {
      for (const retailerId of item.retailer_ids) {
        agents.push({ item, retailerId });
      }
    }

    const stagger = this.options.startStaggerMs ?? 0;
    const results = await Promise.all(
      agents.map(async ({ item, retailerId }, i) => {
        if (stagger) await sleep(stagger * i);
        return this.runAgent(item, retailerId, file);
      }),
    );
    return results;
  }

  private async runAgent(item: WatchlistItem, retailerId: string, file: WatchlistFile): Promise<AgentRunRecord> {
    const agentId = AgentOrchestrator.agentId(item.id, retailerId);
    const record: AgentRunRecord = { agentId, itemId: item.id, retailerId, cycles: 0, finalOutcome: 'pending' };
    this.running.set(agentId, record);

    if (!this.orchestrator.hasAdapter(retailerId)) {
      this.hub.upsert(agentId, {
        watchlistItemId: item.id,
        productName: item.product_name,
        retailerId,
        mode: item.mode,
        phase: 'error',
        state: 'FAILED',
        lastOutcome: 'no_adapter',
      });
      this.hub.event(agentId, 'error', `No adapter registered for retailer "${retailerId}"`);
      record.finalOutcome = 'no_adapter';
      return record;
    }

    const cooldownMs = this.options.cooldownMs ?? item.cooldown_minutes * 60_000;
    const maxCycles = this.options.maxCyclesPerAgent ?? Infinity;

    while (!this.stopped && record.cycles < maxCycles) {
      record.cycles += 1;
      const summary = await this.orchestrator.runItem(item, retailerId, file, { agentId, cycles: record.cycles });
      record.lastSummary = summary;
      record.finalOutcome = summary.outcome;

      if (TERMINAL_OUTCOMES.has(summary.outcome)) {
        this.logger.info('agent reached terminal outcome', { agent_id: agentId, outcome: summary.outcome, cycles: record.cycles });
        break;
      }

      if (this.stopped || record.cycles >= maxCycles) break;

      const nextCheckAt = new Date(Date.now() + cooldownMs).toISOString();
      this.hub.upsert(agentId, {
        watchlistItemId: item.id,
        productName: item.product_name,
        retailerId,
        mode: item.mode,
        phase: 'cooldown',
        state: 'CHECK_AVAILABILITY',
        cycles: record.cycles,
        lastOutcome: summary.outcome,
        nextCheckAt,
      });
      this.hub.event(agentId, 'cooldown', `Cycle ${record.cycles}: ${summary.outcome}. Next check in ${Math.round(cooldownMs / 1000)}s`);
      await this.interruptibleSleep(cooldownMs);
    }

    return record;
  }

  /** Sleep that wakes early when stop() is called. */
  private async interruptibleSleep(ms: number): Promise<void> {
    const step = 250;
    let elapsed = 0;
    while (elapsed < ms && !this.stopped) {
      await sleep(Math.min(step, ms - elapsed));
      elapsed += step;
    }
  }
}
