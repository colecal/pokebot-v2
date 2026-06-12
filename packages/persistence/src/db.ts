import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PolicyDecision } from '@pokebot/policy-engine';
import { SCHEMA_SQL } from './schema.js';

export interface ShoppingAttemptRow {
  id: string;
  trace_id: string;
  watchlist_id: string;
  retailer_id: string;
  mode: string;
  state: string;
  state_history: string[];
  outcome: string | null;
  outcome_detail: string | null;
  total_cents: number | null;
  quantity: number | null;
  created_at: string;
  updated_at: string;
}

const TERMINAL_STATES = ['DONE', 'FAILED', 'BLOCKED_BY_POLICY'];

/**
 * SQLite-backed store (node:sqlite, no native deps). Single writer; all agent
 * state flows through here so a crashed run can be resumed from disk.
 */
export class Store {
  readonly db: DatabaseSync;

  constructor(path: string = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  // ---- policy decisions -------------------------------------------------

  recordPolicyDecision(d: PolicyDecision): void {
    this.db
      .prepare(
        `INSERT INTO policy_decisions
         (timestamp, trace_id, mode, retailer_id, attempted_action, allowed, policy_rule_id, reason, recommended_safe_alternative, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.timestamp,
        d.trace_id,
        d.mode,
        d.retailer_id,
        d.attempted_action,
        d.allowed ? 1 : 0,
        d.policy_rule_id,
        d.reason,
        d.recommended_safe_alternative ?? null,
        d.detail ? JSON.stringify(d.detail) : null,
      );
  }

  listPolicyDecisions(traceId?: string): PolicyDecision[] {
    const rows = traceId
      ? this.db.prepare('SELECT * FROM policy_decisions WHERE trace_id = ? ORDER BY id').all(traceId)
      : this.db.prepare('SELECT * FROM policy_decisions ORDER BY id').all();
    return (rows as Record<string, unknown>[]).map((r) => ({
      timestamp: r.timestamp as string,
      trace_id: r.trace_id as string,
      mode: r.mode as PolicyDecision['mode'],
      retailer_id: r.retailer_id as string,
      attempted_action: r.attempted_action as PolicyDecision['attempted_action'],
      allowed: r.allowed === 1,
      policy_rule_id: r.policy_rule_id as string,
      reason: r.reason as string,
      recommended_safe_alternative: (r.recommended_safe_alternative as string | null) ?? undefined,
      detail: r.detail_json ? JSON.parse(r.detail_json as string) : undefined,
    }));
  }

  // ---- shopping attempts (resumable state machine) ----------------------

  createAttempt(a: {
    id: string;
    trace_id: string;
    watchlist_id: string;
    retailer_id: string;
    mode: string;
    state: string;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO shopping_attempts (id, trace_id, watchlist_id, retailer_id, mode, state, state_history_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.id, a.trace_id, a.watchlist_id, a.retailer_id, a.mode, a.state, JSON.stringify([a.state]), now, now);
  }

  updateAttemptState(id: string, state: string, fields: { outcome?: string; outcome_detail?: string; total_cents?: number; quantity?: number } = {}): void {
    const row = this.db.prepare('SELECT state_history_json FROM shopping_attempts WHERE id = ?').get(id) as
      | { state_history_json: string }
      | undefined;
    if (!row) throw new Error(`Unknown attempt ${id}`);
    const history: string[] = JSON.parse(row.state_history_json);
    history.push(state);
    this.db
      .prepare(
        `UPDATE shopping_attempts SET state = ?, state_history_json = ?,
         outcome = COALESCE(?, outcome), outcome_detail = COALESCE(?, outcome_detail),
         total_cents = COALESCE(?, total_cents), quantity = COALESCE(?, quantity),
         updated_at = ? WHERE id = ?`,
      )
      .run(
        state,
        JSON.stringify(history),
        fields.outcome ?? null,
        fields.outcome_detail ?? null,
        fields.total_cents ?? null,
        fields.quantity ?? null,
        new Date().toISOString(),
        id,
      );
  }

  getAttempt(id: string): ShoppingAttemptRow | undefined {
    const r = this.db.prepare('SELECT * FROM shopping_attempts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToAttempt(r) : undefined;
  }

  /** Attempts interrupted mid-flight (non-terminal, not awaiting a human) — crash recovery. */
  listResumableAttempts(): ShoppingAttemptRow[] {
    const placeholders = TERMINAL_STATES.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM shopping_attempts WHERE state NOT IN (${placeholders}) AND state != 'NEEDS_HUMAN_ACTION' ORDER BY updated_at`)
      .all(...TERMINAL_STATES) as Record<string, unknown>[];
    return rows.map((r) => this.rowToAttempt(r));
  }

  listAttempts(): ShoppingAttemptRow[] {
    const rows = this.db.prepare('SELECT * FROM shopping_attempts ORDER BY created_at').all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToAttempt(r));
  }

  private rowToAttempt(r: Record<string, unknown>): ShoppingAttemptRow {
    return {
      id: r.id as string,
      trace_id: r.trace_id as string,
      watchlist_id: r.watchlist_id as string,
      retailer_id: r.retailer_id as string,
      mode: r.mode as string,
      state: r.state as string,
      state_history: JSON.parse(r.state_history_json as string),
      outcome: (r.outcome as string | null) ?? null,
      outcome_detail: (r.outcome_detail as string | null) ?? null,
      total_cents: (r.total_cents as number | null) ?? null,
      quantity: (r.quantity as number | null) ?? null,
      created_at: r.created_at as string,
      updated_at: r.updated_at as string,
    };
  }

  // ---- carts (idempotent) ------------------------------------------------

  /** Returns false when the idempotency key was already recorded (duplicate add). */
  recordCartState(attemptId: string, idempotencyKey: string, items: unknown[], totalCents: number): boolean {
    try {
      this.db
        .prepare('INSERT INTO cart_states (attempt_id, idempotency_key, items_json, total_cents, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(attemptId, idempotencyKey, JSON.stringify(items), totalCents, new Date().toISOString());
      return true;
    } catch (err) {
      if (String(err).includes('UNIQUE')) return false;
      throw err;
    }
  }

  // ---- notifications (idempotent) -----------------------------------------

  recordNotification(dedupeKey: string, channel: string, eventType: string, payload: unknown, traceId?: string): boolean {
    try {
      this.db
        .prepare('INSERT INTO notifications (dedupe_key, channel, event_type, payload_json, trace_id, sent_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(dedupeKey, channel, eventType, JSON.stringify(payload), traceId ?? null, new Date().toISOString());
      return true;
    } catch (err) {
      if (String(err).includes('UNIQUE')) return false;
      throw err;
    }
  }

  // ---- snapshots / products / orders / approvals ---------------------------

  recordSnapshot(s: { retailer_id: string; product_id?: string; availability?: string; price_cents?: number; raw?: unknown; trace_id?: string }): void {
    this.db
      .prepare('INSERT INTO retailer_snapshots (retailer_id, product_id, availability, price_cents, raw_json, trace_id, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.retailer_id, s.product_id ?? null, s.availability ?? null, s.price_cents ?? null, s.raw ? JSON.stringify(s.raw) : null, s.trace_id ?? null, new Date().toISOString());
  }

  upsertProduct(p: { id: string; retailer_id: string; sku?: string; name: string; url?: string; price_cents?: number; availability?: string }): void {
    this.db
      .prepare(
        `INSERT INTO products (id, retailer_id, sku, name, url, last_price_cents, last_availability, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET last_price_cents = excluded.last_price_cents, last_availability = excluded.last_availability, updated_at = excluded.updated_at`,
      )
      .run(p.id, p.retailer_id, p.sku ?? null, p.name, p.url ?? null, p.price_cents ?? null, p.availability ?? null, new Date().toISOString());
  }

  saveWatchlist(id: string, productName: string, config: unknown): void {
    this.db
      .prepare('INSERT OR REPLACE INTO watchlists (id, product_name, config_json, created_at) VALUES (?, ?, ?, ?)')
      .run(id, productName, JSON.stringify(config), new Date().toISOString());
  }

  recordOrder(o: { id: string; attempt_id: string; retailer_id: string; confirmation_number?: string; items: unknown[]; total_cents: number; payment_fixture_id?: string }): void {
    this.db
      .prepare('INSERT INTO mock_orders (id, attempt_id, retailer_id, confirmation_number, items_json, total_cents, payment_fixture_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(o.id, o.attempt_id, o.retailer_id, o.confirmation_number ?? null, JSON.stringify(o.items), o.total_cents, o.payment_fixture_id ?? null, new Date().toISOString());
  }

  listOrders(): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM mock_orders ORDER BY created_at').all() as Array<Record<string, unknown>>;
  }

  recordApproval(attemptId: string, approvalType: string, granted: boolean, grantedBy?: string): void {
    this.db
      .prepare('INSERT INTO user_approvals (attempt_id, approval_type, granted, granted_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(attemptId, approvalType, granted ? 1 : 0, grantedBy ?? null, new Date().toISOString());
  }

  saveMetricsSnapshot(snapshot: unknown): void {
    this.db.prepare('INSERT INTO metrics_snapshots (snapshot_json, captured_at) VALUES (?, ?)').run(JSON.stringify(snapshot), new Date().toISOString());
  }

  getProductLastPrice(id: string): number | undefined {
    const r = this.db.prepare('SELECT last_price_cents FROM products WHERE id = ?').get(id) as
      | { last_price_cents: number | null }
      | undefined;
    return r?.last_price_cents ?? undefined;
  }

  /** Total completed order spend in cents (drives spending-limit checks across runs). */
  totalSpendCents(): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(total_cents), 0) AS total FROM mock_orders').get() as { total: number };
    return r.total;
  }
}
