import {
  AUTONOMOUS_MODES,
  PolicyEngine,
  PolicyViolationError,
  type PolicyContext,
  type ProofOfControl,
} from '@pokebot/policy-engine';
import {
  AdapterRegistry,
  type ProductInfo,
  type RetailerAdapter,
} from '@pokebot/retailer-adapters';
import {
  PolicyCheckedPage,
  closeBrowser,
  detectObstacle,
  detectOrderConfirmation,
  launchBrowser,
} from '@pokebot/browser-automation';
import { CheckoutStateMachine, SpendingTracker, type CheckoutState } from '@pokebot/checkout';
import { MockCommerceApiProvider, ScopedCommerceClient, type CommerceApiProvider } from '@pokebot/commerce-api';
import { Notifier, type ChannelName } from '@pokebot/notifications';
import { AgentStatusHub, Logger, MetricsRegistry, newAttemptId, newTraceId, type AgentPhase, type AgentStatus } from '@pokebot/observability';
import { TEST_CARD_VISA_OK, TEST_SHIPPING } from '@pokebot/payment-fixtures';
import { Store } from '@pokebot/persistence';
import { dollarsToCents, type WatchlistFile, type WatchlistItem } from '@pokebot/watchlists';
import { consoleHandoffHandler, type HandoffHandler } from './handoff.js';
import { verifyProofOfControl } from './proof-of-control.js';
import { CircuitBreaker, RateLimiter, withRetries } from './reliability.js';

export interface OrchestratorDeps {
  registry: AdapterRegistry;
  engine: PolicyEngine;
  store: Store;
  notifier: Notifier;
  logger: Logger;
  metrics: MetricsRegistry;
  /** Optional live-status sink for the multi-agent dashboard. */
  statusHub?: AgentStatusHub;
}

/** Per-attempt reporting context supplied by the supervisor for the dashboard. */
export interface ReportingContext {
  agentId?: string;
  cycles?: number;
}

/** Bound reporter handed to the flow methods so they can emit live status/events. */
export interface AgentReporter {
  status(partial: Partial<AgentStatus>): void;
  event(type: string, message: string, url?: string): void;
}

/** Maps a fine-grained checkout state to a coarse dashboard phase. */
export function phaseForState(state: CheckoutState): AgentPhase {
  switch (state) {
    case 'DONE':
      return 'done';
    case 'FAILED':
      return 'error';
    case 'BLOCKED_BY_POLICY':
      return 'blocked';
    case 'NEEDS_HUMAN_ACTION':
      return 'handoff';
    case 'INIT':
    case 'LOAD_WATCHLIST':
    case 'SELECT_RETAILER':
    case 'VERIFY_POLICY_MODE':
    case 'SEARCH_PRODUCT':
    case 'OPEN_PRODUCT_PAGE':
    case 'CHECK_AVAILABILITY':
    case 'VALIDATE_PRICE':
    case 'VALIDATE_QUANTITY':
      return 'monitoring';
    default:
      return 'checkout';
  }
}

export interface OrchestratorOptions {
  headless?: boolean;
  artifactsDir?: string;
  /** Promo code to try in autonomous modes (mock store accepts PIKA10). */
  promoCode?: string;
  desiredQuantity?: number;
  /** How many availability checks before giving up on an out-of-stock item. */
  maxAvailabilityPolls?: number;
  retryBudget?: number;
  apiProvider?: CommerceApiProvider;
  handoffHandler?: HandoffHandler;
}

export interface AttemptSummary {
  attemptId: string;
  traceId: string;
  watchlistItemId: string;
  retailerId: string;
  mode: string;
  finalState: CheckoutState;
  outcome: string;
  detail?: string;
  totalCents?: number;
  confirmationNumber?: string;
}

const nonRetryable = (err: unknown): boolean => !(err instanceof PolicyViolationError);

export class AgentOrchestrator {
  private readonly handoff: HandoffHandler;
  private readonly rateLimiters = new Map<string, RateLimiter>();
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(
    private readonly deps: OrchestratorDeps,
    private readonly options: OrchestratorOptions = {},
  ) {
    this.handoff = options.handoffHandler ?? consoleHandoffHandler(deps.logger);
    // Trace audit: EVERY policy decision is persisted, logged, and counted.
    deps.engine.onDecision((d) => {
      deps.store.recordPolicyDecision(d);
      deps.logger.info('policy decision', { ...d });
      deps.metrics.increment('policy_decisions_total', {
        allowed: String(d.allowed),
        action: d.attempted_action,
        rule: d.policy_rule_id,
      });
    });
  }

  /** Whether an adapter is registered for the given retailer. */
  hasAdapter(retailerId: string): boolean {
    return this.deps.registry.has(retailerId);
  }

  /** Crash recovery: close out interrupted attempts, honestly marked. */
  recoverInterrupted(): string[] {
    const interrupted = this.deps.store.listResumableAttempts();
    for (const attempt of interrupted) {
      this.deps.store.updateAttemptState(attempt.id, 'FAILED', {
        outcome: 'interrupted',
        outcome_detail: `recovered on startup; last state was ${attempt.state}`,
      });
      this.deps.logger.warn('recovered interrupted attempt', { attempt_id: attempt.id, last_state: attempt.state });
    }
    return interrupted.map((a) => a.id);
  }

  async runWatchlist(file: WatchlistFile): Promise<AttemptSummary[]> {
    const items = [...file.items].sort((a, b) => a.priority - b.priority);
    const summaries: AttemptSummary[] = [];
    for (const item of items) {
      this.deps.store.saveWatchlist(item.id, item.product_name, item);
      for (const retailerId of item.retailer_ids) {
        if (!this.deps.registry.has(retailerId)) {
          this.deps.logger.warn('no adapter for retailer; skipping (graceful degradation)', { retailer: retailerId });
          continue;
        }
        summaries.push(await this.runItem(item, retailerId, file));
      }
    }
    return summaries;
  }

  /** Stable agent id used to correlate dashboard status across monitor cycles. */
  static agentId(itemId: string, retailerId: string): string {
    return `${itemId}::${retailerId}`;
  }

  private report(agentId: string | undefined, partial: Parameters<AgentStatusHub['upsert']>[1]): void {
    if (agentId && this.deps.statusHub) this.deps.statusHub.upsert(agentId, partial);
  }

  private reportEvent(agentId: string | undefined, type: string, message: string, url?: string): void {
    if (agentId && this.deps.statusHub) this.deps.statusHub.event(agentId, type, message, url);
  }

  async runItem(item: WatchlistItem, retailerId: string, file: WatchlistFile, reporting: ReportingContext = {}): Promise<AttemptSummary> {
    const adapter = this.deps.registry.get(retailerId);
    const caps = adapter.capabilities;
    const traceId = newTraceId();
    const attemptId = newAttemptId();
    const logger = this.deps.logger.child({ trace_id: traceId, attempt_id: attemptId, retailer: retailerId });
    const channels = item.notification_channels as ChannelName[];
    const agentId = reporting.agentId ?? AgentOrchestrator.agentId(item.id, retailerId);
    const cycles = reporting.cycles ?? 0;

    // Identity fields only — volatile fields (productUrl, price, availability)
    // are reported separately so the hub's merge keeps the latest discovered
    // values instead of being reset on every status update.
    const baseStatus = {
      watchlistItemId: item.id,
      productName: item.product_name,
      retailerId,
      retailerName: caps.display_name,
      mode: item.mode,
      cycles,
      traceId,
    };
    this.report(agentId, {
      ...baseStatus,
      phase: 'monitoring',
      state: 'INIT',
      ...(item.product_url ? { productUrl: item.product_url } : {}),
    });
    const reporter: AgentReporter = {
      status: (partial) => this.report(agentId, { ...baseStatus, ...partial }),
      event: (type, message, url) => this.reportEvent(agentId, type, message, url),
    };

    const tracker = new SpendingTracker(
      {
        maxPriceCents: dollarsToCents(item.max_price),
        maxQuantity: item.max_quantity,
        spendingLimitCents: dollarsToCents(item.spending_limit),
      },
      this.deps.store.totalSpendCents(),
    );

    const proof: ProofOfControl = verifyProofOfControl(file.owned_store);
    const policyCtx = (): PolicyContext => ({
      mode: item.mode,
      capabilities: caps,
      traceId,
      spending: tracker.state,
      proofOfControl: proof,
      grantedApiScopes: file.approved_api?.granted_scopes,
      paymentIsTestFixture: true, // only fixtures are wired; see @pokebot/payment-fixtures
      productionPaymentApproved: file.owned_store?.production_payment_approved ?? false,
      traceAuditActive: true,
    });

    this.deps.store.createAttempt({
      id: attemptId,
      trace_id: traceId,
      watchlist_id: item.id,
      retailer_id: retailerId,
      mode: item.mode,
      state: 'INIT',
    });
    const sm = new CheckoutStateMachine((change) => {
      this.deps.store.updateAttemptState(attemptId, change.to);
      logger.info('state transition', { from: change.from, to: change.to, note: change.note });
      this.deps.metrics.increment('checkout_state_transitions_total', { to: change.to });
      this.report(agentId, { ...baseStatus, phase: phaseForState(change.to), state: change.to });
    });

    const finish = (outcome: string, detail?: string, extra?: Partial<AttemptSummary>): AttemptSummary => {
      this.deps.store.updateAttemptState(attemptId, sm.state, { outcome, outcome_detail: detail });
      this.deps.metrics.increment('attempts_total', { outcome, mode: item.mode, retailer: retailerId });
      logger.info('attempt finished', { outcome, detail, final_state: sm.state });
      // An agent that handed off to a human stays visibly in 'handoff' so the
      // dashboard keeps showing the "open & checkout" call to action.
      const phase = outcome === 'awaiting_human' || outcome === 'human_completed_unconfirmed' ? 'handoff' : phaseForState(sm.state);
      this.report(agentId, {
        ...baseStatus,
        phase,
        state: sm.state,
        lastOutcome: outcome,
        ...(extra?.totalCents !== undefined ? { priceCents: extra.totalCents } : {}),
      });
      this.reportEvent(agentId, `outcome_${outcome}`, `${outcome}${detail ? `: ${detail}` : ''}`, item.product_url);
      return {
        attemptId,
        traceId,
        watchlistItemId: item.id,
        retailerId,
        mode: item.mode,
        finalState: sm.state,
        outcome,
        detail,
        ...extra,
      };
    };

    // Circuit breaker per retailer.
    const breaker = this.breakers.get(retailerId) ?? new CircuitBreaker();
    this.breakers.set(retailerId, breaker);
    if (!breaker.canExecute()) {
      sm.transition('FAILED', 'circuit breaker open');
      return finish('circuit_open', `retailer ${retailerId} circuit breaker is open; skipping`);
    }

    // Per-retailer rate limiting.
    const limiter =
      this.rateLimiters.get(retailerId) ??
      new RateLimiter(caps.rate_limit_policy.requests_per_minute, caps.rate_limit_policy.burst);
    this.rateLimiters.set(retailerId, limiter);
    await limiter.acquire();

    try {
      sm.transition('LOAD_WATCHLIST');
      sm.transition('SELECT_RETAILER', `selected ${retailerId}`);
      sm.transition('VERIFY_POLICY_MODE');

      // Hard mode gate before any page is touched.
      const modeDecision = this.deps.engine.evaluate({ type: 'observe_page', detail: { phase: 'mode_check' } }, policyCtx());
      if (!modeDecision.allowed) {
        sm.transition('BLOCKED_BY_POLICY', modeDecision.reason);
        await this.notifyBlocked(channels, item, modeDecision.reason, traceId);
        return finish('blocked_by_policy', modeDecision.reason);
      }

      let summary: AttemptSummary;
      if (item.mode === 'approved_api_autonomous') {
        summary = await this.runApiCheckout(item, sm, tracker, policyCtx, attemptId, traceId, channels, finish, reporter);
      } else {
        summary = await this.runBrowserFlow(item, adapter, sm, tracker, policyCtx, attemptId, traceId, channels, finish, logger, reporter);
      }
      breaker.recordSuccess();
      return summary;
    } catch (err) {
      breaker.recordFailure();
      if (err instanceof PolicyViolationError) {
        if (!sm.isTerminal) sm.transition('BLOCKED_BY_POLICY', err.decision.reason);
        await this.notifyBlocked(channels, item, err.decision.reason, traceId);
        return finish('blocked_by_policy', `[${err.decision.policy_rule_id}] ${err.decision.reason}`);
      }
      const retryExhausted = String(err).includes('Retry budget exhausted');
      if (!sm.isTerminal) sm.transition('FAILED', String(err));
      await this.deps.notifier.notify(channels, {
        event: retryExhausted ? 'retry_exhausted' : 'error',
        title: retryExhausted ? `Retries exhausted: ${item.product_name}` : `Error: ${item.product_name}`,
        body: String(err),
        traceId,
        dedupeKey: `error:${attemptId}`,
      });
      return finish(retryExhausted ? 'retry_exhausted' : 'failed', String(err));
    }
  }

  // ---- browser flow (sandbox / owned / assisted) --------------------------

  private async runBrowserFlow(
    item: WatchlistItem,
    adapter: RetailerAdapter,
    sm: CheckoutStateMachine,
    tracker: SpendingTracker,
    policyCtx: () => PolicyContext,
    attemptId: string,
    traceId: string,
    channels: ChannelName[],
    finish: (outcome: string, detail?: string, extra?: Partial<AttemptSummary>) => AttemptSummary,
    logger: Logger,
    reporter: AgentReporter,
  ): Promise<AttemptSummary> {
    const caps = adapter.capabilities;
    const { browser, context } = await launchBrowser({ headless: this.options.headless ?? true });
    const page = await context.newPage();
    const pcp = new PolicyCheckedPage({
      page,
      engine: this.deps.engine,
      contextProvider: policyCtx,
      logger,
      metrics: this.deps.metrics,
      artifactsDir: this.options.artifactsDir,
    });

    try {
      // SEARCH / OPEN PRODUCT PAGE
      let product: ProductInfo | undefined;
      if (item.product_url) {
        sm.transition('OPEN_PRODUCT_PAGE', 'direct product_url');
        await adapter.openProductPage(pcp, item.product_url);
        product = { id: item.sku ?? item.id, name: item.product_name, url: item.product_url, availability: 'unknown' };
      } else {
        sm.transition('SEARCH_PRODUCT');
        const results = await withRetries(() => adapter.searchProduct(pcp, item.keywords.length ? item.keywords : [item.product_name]), {
          budget: this.options.retryBudget ?? 2,
          retryable: nonRetryable,
          onRetry: (n, e) => logger.warn('search retry', { attempt: n, error: String(e) }),
        });
        const { matchesWatchlistItem } = await import('@pokebot/watchlists');
        product = results.find((r) => matchesWatchlistItem(item, r.name));
        if (!product) {
          sm.transition('NEEDS_HUMAN_ACTION', 'no matching product found');
          sm.transition('RECORD_RESULT');
          sm.transition('DONE');
          return finish('no_match', 'no product matched the watchlist keywords');
        }
        await this.deps.notifier.notify(channels, {
          event: 'product_matched',
          title: `Matched: ${product.name}`,
          body: `Found at ${caps.display_name} for ${product.priceCents !== undefined ? `$${(product.priceCents / 100).toFixed(2)}` : 'unknown price'}`,
          traceId,
          url: product.url,
          dedupeKey: `match:${item.id}:${product.id}`,
        });
        sm.transition('OPEN_PRODUCT_PAGE');
        await adapter.openProductPage(pcp, product.url);
      }

      // CHECK AVAILABILITY (with bounded, rate-limited polling)
      sm.transition('CHECK_AVAILABILITY');
      const polls = Math.max(1, this.options.maxAvailabilityPolls ?? 1);
      let availability = await adapter.checkAvailability(pcp);
      for (let i = 1; i < polls && availability === 'out_of_stock'; i++) {
        this.deps.engine.enforce({ type: 'poll_availability', pollIntervalMs: caps.min_poll_interval_ms }, policyCtx());
        await new Promise((r) => setTimeout(r, caps.min_poll_interval_ms));
        sm.transition('CHECK_AVAILABILITY', `poll ${i + 1}/${polls}`);
        await adapter.openProductPage(pcp, product.url);
        availability = await adapter.checkAvailability(pcp);
      }
      this.deps.store.recordSnapshot({ retailer_id: caps.retailer_id, product_id: product.id, availability, trace_id: traceId });
      reporter.status({ availability, productUrl: product.url });
      if (availability === 'out_of_stock' || availability === 'unknown') {
        sm.transition('SEND_NOTIFICATION', `availability=${availability}`);
        sm.transition('RECORD_RESULT');
        sm.transition('DONE');
        return finish('not_available', `availability: ${availability}`);
      }
      reporter.event('in_stock', `In stock at ${caps.display_name} (${availability})`, product.url);
      await this.deps.notifier.notify(channels, {
        event: 'in_stock',
        title: `In stock: ${product.name}`,
        body: `${caps.display_name} reports ${availability}`,
        traceId,
        url: product.url,
        dedupeKey: `instock:${item.id}:${product.id}:${availability}`,
      });

      // VALIDATE PRICE
      sm.transition('VALIDATE_PRICE');
      const priceCents = (await adapter.checkPrice(pcp)) ?? product.priceCents;
      if (priceCents === undefined) {
        sm.transition('FAILED', 'price unreadable (malformed product data)');
        return finish('failed', 'could not read a price from the product page');
      }
      const lastPrice = this.deps.store.getProductLastPrice(`${caps.retailer_id}:${product.id}`);
      this.deps.store.upsertProduct({
        id: `${caps.retailer_id}:${product.id}`,
        retailer_id: caps.retailer_id,
        sku: item.sku,
        name: product.name,
        url: product.url,
        price_cents: priceCents,
        availability,
      });
      if (lastPrice !== undefined && priceCents < lastPrice) {
        await this.deps.notifier.notify(channels, {
          event: 'price_drop',
          title: `Price drop: ${product.name}`,
          body: `$${(lastPrice / 100).toFixed(2)} → $${(priceCents / 100).toFixed(2)}`,
          traceId,
          dedupeKey: `pricedrop:${item.id}:${priceCents}`,
        });
      }
      product.priceCents = priceCents;
      reporter.status({ priceCents, availability });
      if (!tracker.priceOk(priceCents)) {
        sm.transition('SEND_NOTIFICATION', 'price above limit');
        await this.deps.notifier.notify(channels, {
          event: 'blocked_by_policy',
          title: `Price above limit: ${product.name}`,
          body: `$${(priceCents / 100).toFixed(2)} exceeds max_price $${item.max_price.toFixed(2)}`,
          traceId,
          dedupeKey: `priceblock:${attemptId}`,
        });
        sm.transition('RECORD_RESULT');
        sm.transition('DONE');
        return finish('price_above_limit', `price ${priceCents}¢ > max ${dollarsToCents(item.max_price)}¢`);
      }

      // VALIDATE QUANTITY
      sm.transition('VALIDATE_QUANTITY');
      const quantity = Math.min(this.options.desiredQuantity ?? 1, item.max_quantity);

      // ----- third_party_user_assisted: stop here and hand off ------------
      const autonomous = AUTONOMOUS_MODES.includes(item.mode) && caps.kind !== 'third_party';
      if (!autonomous || item.require_manual_review) {
        sm.transition('NEEDS_HUMAN_ACTION', item.require_manual_review ? 'manual review required by watchlist' : 'third-party retailer: human completes checkout');
        this.deps.metrics.increment('human_handoffs_total', { retailer: caps.retailer_id });
        reporter.event('handoff', `Ready for you: ${product.name} in stock at ${caps.display_name} ($${(priceCents / 100).toFixed(2)}) — open to checkout`, product.url);
        await this.deps.notifier.notify(channels, {
          event: 'human_action_required',
          title: `Action needed: ${product.name}`,
          body: `In stock at ${caps.display_name} for $${(priceCents / 100).toFixed(2)}. Open ${product.url} to complete the purchase yourself.`,
          traceId,
          url: product.url,
          dedupeKey: `handoff:${attemptId}`,
        });
        const result = await this.handoff({
          attemptId,
          traceId,
          retailerId: caps.retailer_id,
          retailerName: caps.display_name,
          productName: product.name,
          priceCents,
          quantity,
          url: product.url,
          obstacle: 'checkout',
          reason: 'Login, CAPTCHA, queue, payment and final purchase are reserved for humans on third-party retailers.',
        });
        this.deps.store.recordApproval(attemptId, 'manual_checkout', result === 'completed', 'human');
        if (result === 'completed') {
          // Post-action observation only: did a confirmation page appear?
          const confirmed = await pcp.perform({ type: 'observe_page', detail: { phase: 'post_human_checkout' } }, (p) =>
            detectOrderConfirmation(p),
          );
          sm.transition('CAPTURE_CONFIRMATION', confirmed ? 'human order confirmed' : 'no confirmation visible');
          await pcp.screenshot('post-human-checkout');
          sm.transition('SEND_NOTIFICATION');
          sm.transition('RECORD_RESULT');
          sm.transition('DONE');
          return finish(confirmed ? 'human_completed' : 'human_completed_unconfirmed');
        }
        sm.transition('RECORD_RESULT');
        sm.transition('DONE');
        return finish('awaiting_human', 'user was notified; agent did not act further');
      }

      // ----- autonomous checkout (sandbox / owned store) -------------------
      sm.transition('ADD_TO_CART');
      const cartKey = `${attemptId}:${product.id}:${quantity}`;
      const fresh = this.deps.store.recordCartState(attemptId, cartKey, [{ productId: product.id, quantity }], priceCents * quantity);
      if (fresh) {
        await adapter.addToCart!(pcp, quantity, product);
      } else {
        logger.info('cart action already recorded; skipping duplicate add (idempotent)');
      }
      await this.deps.notifier.notify(channels, {
        event: 'added_to_cart',
        title: `Added to cart: ${product.name}`,
        body: `${quantity} × $${(priceCents / 100).toFixed(2)} at ${caps.display_name}`,
        traceId,
        dedupeKey: `cart:${cartKey}`,
      });

      sm.transition('REVIEW_CART');
      let { totalCents } = await adapter.reviewCart!(pcp);

      if (this.options.promoCode && adapter.applyPromo) {
        sm.transition('APPLY_ALLOWED_PROMOS', this.options.promoCode);
        await adapter.applyPromo(pcp, this.options.promoCode);
        totalCents = (await adapter.reviewCart!(pcp)).totalCents;
      }

      // Checkout gates: detect mock captcha/queue and demo-complete them
      // (policy decides; on a real third-party site this path is unreachable).
      await adapter.openCheckout?.(pcp);
      for (let i = 0; i < 6; i++) {
        const obstacle = await detectObstacle(page);
        if (obstacle === 'captcha' && adapter.solveMockCaptcha) {
          await adapter.solveMockCaptcha(pcp); // enforced by POL-021
          continue;
        }
        if (obstacle === 'queue' && adapter.advanceMockQueue) {
          await adapter.advanceMockQueue(pcp);
          continue;
        }
        break;
      }

      sm.transition('ENTER_SHIPPING_FIXTURE');
      await adapter.enterShipping!(pcp, TEST_SHIPPING);

      sm.transition('ENTER_TEST_PAYMENT_FIXTURE');
      await withRetries(() => adapter.enterPayment!(pcp, TEST_CARD_VISA_OK), {
        budget: this.options.retryBudget ?? 2,
        retryable: (e) => nonRetryable(e) && !String(e).includes('declined'),
        onRetry: (n, e) => logger.warn('payment retry', { attempt: n, error: String(e) }),
      });

      sm.transition('REVIEW_ORDER');
      const review = await adapter.reviewOrder!(pcp);
      totalCents = review.totalCents;

      // PLACE_ORDER preconditions (mirrored in POL-040..044; checked here too
      // so the attempt records a clean BLOCKED state instead of an exception).
      if (tracker.wouldExceed(totalCents)) {
        sm.transition('BLOCKED_BY_POLICY', 'spending limit would be exceeded');
        await this.notifyBlocked(channels, item, `order total $${(totalCents / 100).toFixed(2)} would exceed spending limit`, traceId);
        return finish('blocked_by_policy', 'spending limit');
      }

      sm.transition('PLACE_ORDER');
      const confirmation = await adapter.placeOrder!(pcp, { totalCents, quantity });

      sm.transition('CAPTURE_CONFIRMATION', confirmation.confirmationNumber);
      tracker.commit(confirmation.totalCents);
      this.deps.store.recordOrder({
        id: `order_${attemptId}`,
        attempt_id: attemptId,
        retailer_id: caps.retailer_id,
        confirmation_number: confirmation.confirmationNumber,
        items: [{ productId: product.id, quantity, unitPriceCents: priceCents }],
        total_cents: confirmation.totalCents,
        payment_fixture_id: TEST_CARD_VISA_OK.id,
      });
      await pcp.screenshot('order-confirmation');

      sm.transition('SEND_NOTIFICATION');
      await this.deps.notifier.notify(channels, {
        event: 'order_completed',
        title: `Order completed: ${product.name}`,
        body: `Confirmation ${confirmation.confirmationNumber}, total $${(confirmation.totalCents / 100).toFixed(2)} (test payment) at ${caps.display_name}`,
        traceId,
        dedupeKey: `order:${attemptId}`,
      });

      sm.transition('RECORD_RESULT');
      this.deps.store.updateAttemptState(attemptId, 'RECORD_RESULT', {
        total_cents: confirmation.totalCents,
        quantity,
      });
      sm.transition('DONE');
      return finish('purchased', confirmation.confirmationNumber, {
        totalCents: confirmation.totalCents,
        confirmationNumber: confirmation.confirmationNumber,
      });
    } finally {
      await closeBrowser(browser, context).catch(() => undefined);
    }
  }

  // ---- approved official-API flow -----------------------------------------

  private async runApiCheckout(
    item: WatchlistItem,
    sm: CheckoutStateMachine,
    tracker: SpendingTracker,
    policyCtx: () => PolicyContext,
    attemptId: string,
    traceId: string,
    channels: ChannelName[],
    finish: (outcome: string, detail?: string, extra?: Partial<AttemptSummary>) => AttemptSummary,
    reporter: AgentReporter,
  ): Promise<AttemptSummary> {
    const provider = this.options.apiProvider ?? new MockCommerceApiProvider();
    const client = new ScopedCommerceClient(provider, this.deps.engine, policyCtx);
    const productId = item.sku ?? item.id;

    sm.transition('SEARCH_PRODUCT', 'api: getProduct');
    const product = await client.getProduct(productId);
    if (!product) {
      sm.transition('SEND_NOTIFICATION', 'api: product not found');
      sm.transition('RECORD_RESULT');
      sm.transition('DONE');
      return finish('no_match', `API provider has no product "${productId}"`);
    }
    sm.transition('OPEN_PRODUCT_PAGE', 'api: product loaded');

    sm.transition('CHECK_AVAILABILITY', 'api: checkInventory');
    const inventory = await client.checkInventory(productId);
    if (!inventory.available) {
      sm.transition('SEND_NOTIFICATION', 'api: unavailable');
      sm.transition('RECORD_RESULT');
      sm.transition('DONE');
      return finish('not_available', 'API inventory unavailable');
    }

    reporter.status({ availability: 'in_stock', priceCents: product.priceCents });
    reporter.event('in_stock', `Available via official API: ${product.name} ($${(product.priceCents / 100).toFixed(2)})`);

    sm.transition('VALIDATE_PRICE');
    if (!tracker.priceOk(product.priceCents)) {
      sm.transition('SEND_NOTIFICATION', 'price above limit');
      sm.transition('RECORD_RESULT');
      sm.transition('DONE');
      return finish('price_above_limit', `API price ${product.priceCents}¢ exceeds limit`);
    }
    sm.transition('VALIDATE_QUANTITY');
    const quantity = Math.min(this.options.desiredQuantity ?? 1, item.max_quantity);

    // API checkout has no cart/shipping/payment pages; pass through the
    // corresponding states as no-ops so the audit trail stays uniform.
    sm.transition('ADD_TO_CART', 'api: order line assembled');
    sm.transition('REVIEW_CART', 'api: n/a');
    sm.transition('ENTER_SHIPPING_FIXTURE', 'api: account address on file');
    sm.transition('ENTER_TEST_PAYMENT_FIXTURE', 'api: tokenized test payment');
    sm.transition('REVIEW_ORDER');

    sm.transition('PLACE_ORDER', 'api: createOrder');
    const order = await client.createOrder([{ productId, quantity, unitPriceCents: product.priceCents }]);
    if (order.status !== 'confirmed') {
      sm.transition('FAILED', 'api order declined');
      return finish('failed', 'API order was declined');
    }

    sm.transition('CAPTURE_CONFIRMATION', order.confirmationNumber);
    tracker.commit(order.totalCents);
    this.deps.store.recordOrder({
      id: `order_${attemptId}`,
      attempt_id: attemptId,
      retailer_id: 'approved_api',
      confirmation_number: order.confirmationNumber,
      items: order.items,
      total_cents: order.totalCents,
      payment_fixture_id: 'api_test_token',
    });
    sm.transition('SEND_NOTIFICATION');
    await this.deps.notifier.notify(channels, {
      event: 'order_completed',
      title: `API order completed: ${product.name}`,
      body: `Confirmation ${order.confirmationNumber}, total $${(order.totalCents / 100).toFixed(2)} via official API`,
      traceId,
      dedupeKey: `order:${attemptId}`,
    });
    sm.transition('RECORD_RESULT');
    this.deps.store.updateAttemptState(attemptId, 'RECORD_RESULT', { total_cents: order.totalCents, quantity });
    sm.transition('DONE');
    return finish('purchased', order.confirmationNumber, {
      totalCents: order.totalCents,
      confirmationNumber: order.confirmationNumber,
    });
  }

  private async notifyBlocked(channels: ChannelName[], item: WatchlistItem, reason: string, traceId: string): Promise<void> {
    await this.deps.notifier.notify(channels, {
      event: 'blocked_by_policy',
      title: `Blocked by policy: ${item.product_name}`,
      body: reason,
      traceId,
      dedupeKey: `blocked:${traceId}`,
    });
  }
}
