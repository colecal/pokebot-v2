import { EventEmitter } from 'node:events';

/**
 * Coarse lifecycle phase for an agent, used to colour the dashboard. Distinct
 * from the fine-grained checkout state (which is also reported).
 */
export type AgentPhase =
  | 'idle'
  | 'monitoring'
  | 'cooldown'
  | 'checkout'
  | 'handoff'
  | 'done'
  | 'blocked'
  | 'error';

export interface AgentStatus {
  agentId: string;
  watchlistItemId: string;
  productName: string;
  retailerId: string;
  retailerName?: string;
  mode: string;
  phase: AgentPhase;
  /** Fine-grained checkout state (INIT, CHECK_AVAILABILITY, PLACE_ORDER, …). */
  state: string;
  productUrl?: string;
  priceCents?: number;
  availability?: string;
  /** How many monitor cycles this agent has run. */
  cycles: number;
  /** ISO timestamp of the next scheduled check while in cooldown. */
  nextCheckAt?: string;
  lastOutcome?: string;
  lastEvent?: string;
  traceId?: string;
  updatedAt: string;
}

export interface AgentEvent {
  ts: string;
  agentId: string;
  type: string;
  message: string;
  url?: string;
}

export type HubMessage =
  | { kind: 'status'; status: AgentStatus }
  | { kind: 'event'; event: AgentEvent };

/**
 * In-process pub/sub for live agent status. The supervisor and orchestrator
 * write to it; the dashboard streams from it over SSE. Keeps current status
 * per agent plus a ring buffer of recent events for late subscribers.
 */
export class AgentStatusHub {
  private readonly agents = new Map<string, AgentStatus>();
  private readonly events: AgentEvent[] = [];
  private readonly emitter = new EventEmitter();

  constructor(private readonly eventBufferSize = 200) {
    this.emitter.setMaxListeners(0);
  }

  /** Create or merge an agent's status, then broadcast it. */
  upsert(agentId: string, partial: Partial<AgentStatus> & Pick<AgentStatus, 'watchlistItemId' | 'productName' | 'retailerId' | 'mode'>): AgentStatus {
    const prev = this.agents.get(agentId);
    const next: AgentStatus = {
      agentId,
      phase: 'idle',
      state: 'INIT',
      cycles: 0,
      ...prev,
      ...partial,
      updatedAt: new Date().toISOString(),
    };
    this.agents.set(agentId, next);
    this.emitter.emit('message', { kind: 'status', status: next } satisfies HubMessage);
    return next;
  }

  /** Record a discrete event (in_stock, handoff, purchased, …) and broadcast. */
  event(agentId: string, type: string, message: string, url?: string): void {
    const event: AgentEvent = { ts: new Date().toISOString(), agentId, type, message, url };
    this.events.push(event);
    if (this.events.length > this.eventBufferSize) this.events.splice(0, this.events.length - this.eventBufferSize);
    const status = this.agents.get(agentId);
    if (status) this.agents.set(agentId, { ...status, lastEvent: message, updatedAt: event.ts });
    this.emitter.emit('message', { kind: 'event', event } satisfies HubMessage);
  }

  snapshot(): { agents: AgentStatus[]; events: AgentEvent[] } {
    return {
      agents: [...this.agents.values()].sort((a, b) => a.agentId.localeCompare(b.agentId)),
      events: [...this.events].reverse(),
    };
  }

  /** Subscribe to the live message stream; returns an unsubscribe function. */
  subscribe(cb: (msg: HubMessage) => void): () => void {
    this.emitter.on('message', cb);
    return () => this.emitter.off('message', cb);
  }
}
