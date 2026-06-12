import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { AgentStatusHub } from '@pokebot/observability';
import { authorizeTarget, type AuthDecision } from './authorization.js';
import { describeStep, isSensitive, type Flow, type Step } from './flow.js';
import { heuristicPromptHandler, type PromptHandler } from './prompt-handler.js';

export interface StepResult {
  index: number;
  step: Step;
  status: 'ok' | 'skipped' | 'failed' | 'paused';
  detail?: string;
}

export interface RunResult {
  flow: string;
  authorized: AuthDecision;
  steps: StepResult[];
  completed: boolean;
}

export interface RunnerOptions {
  headless?: boolean;
  artifactsDir?: string;
  promptHandler?: PromptHandler;
  statusHub?: AgentStatusHub;
  /** Called when a sensitive step is reached on an unauthorized target. */
  onUnauthorized?: (step: Step) => 'pause' | 'skip' | 'abort';
  /** A live page to drive (used by the interactive builder for record-and-run). */
  page?: Page;
}

/**
 * Executes a Flow step-by-step. Non-sensitive steps run against any target;
 * sensitive purchase steps require an authorized target (see authorizeTarget).
 */
export class FlowRunner {
  private readonly promptHandler: PromptHandler;
  private readonly artifactsDir: string;

  constructor(private readonly options: RunnerOptions = {}) {
    this.promptHandler = options.promptHandler ?? heuristicPromptHandler;
    this.artifactsDir = options.artifactsDir ?? 'artifacts/flows';
  }

  async run(flow: Flow): Promise<RunResult> {
    const auth = authorizeTarget(flow);
    const agentId = `flow::${flow.name}`;
    const hub = this.options.statusHub;
    hub?.upsert(agentId, { watchlistItemId: flow.name, productName: flow.name, retailerId: new URL(flow.target.base_url).hostname, mode: auth.authorized ? 'authorized' : 'unauthorized', phase: 'monitoring', state: 'START' });

    let ownPage = false;
    let browser: Browser | undefined;
    let page: Page;
    if (this.options.page) {
      page = this.options.page;
    } else {
      browser = await chromium.launch({ headless: this.options.headless ?? true });
      page = await (await browser.newContext()).newPage();
      ownPage = true;
    }

    const results: StepResult[] = [];
    let completed = true;
    try {
      for (let i = 0; i < flow.steps.length; i++) {
        const step = flow.steps[i]!;
        hub?.upsert(agentId, { watchlistItemId: flow.name, productName: flow.name, retailerId: new URL(flow.target.base_url).hostname, mode: auth.authorized ? 'authorized' : 'unauthorized', phase: isSensitive(step) ? 'checkout' : 'monitoring', state: step.type, cycles: i + 1 });

        if (isSensitive(step) && !auth.authorized) {
          const action = this.options.onUnauthorized?.(step) ?? 'pause';
          hub?.event(agentId, 'handoff', `Sensitive step "${step.type}" needs an authorized target: ${auth.reason}`);
          results.push({ index: i, step, status: action === 'skip' ? 'skipped' : 'paused', detail: auth.reason });
          if (action === 'abort') {
            completed = false;
            break;
          }
          continue;
        }

        try {
          const detail = await this.execute(page, step, flow, i);
          results.push({ index: i, step, status: 'ok', detail });
          hub?.event(agentId, step.type, describeStep(step, i) + (detail ? ` — ${detail}` : ''));
        } catch (err) {
          results.push({ index: i, step, status: 'failed', detail: String(err) });
          hub?.event(agentId, 'error', `Step ${i + 1} (${step.type}) failed: ${String(err)}`);
          completed = false;
          break;
        }
      }
    } finally {
      if (ownPage && browser) await browser.close().catch(() => undefined);
    }

    hub?.upsert(agentId, { watchlistItemId: flow.name, productName: flow.name, retailerId: new URL(flow.target.base_url).hostname, mode: auth.authorized ? 'authorized' : 'unauthorized', phase: completed ? 'done' : results.some((r) => r.status === 'paused') ? 'handoff' : 'error', state: completed ? 'DONE' : 'STOPPED', lastOutcome: completed ? 'completed' : 'incomplete' });
    return { flow: flow.name, authorized: auth, steps: results, completed };
  }

  /** Run a single step against a live page (used by the interactive builder). */
  async execute(page: Page, step: Step, flow: Flow, index: number): Promise<string> {
    switch (step.type) {
      case 'goto':
        await page.goto(step.url, { waitUntil: 'domcontentloaded' });
        return page.url();
      case 'click': {
        const locator = step.selector ? page.locator(step.selector) : page.getByText(step.text!, { exact: false });
        await locator.first().click({ timeout: 10_000 });
        return 'clicked';
      }
      case 'fill': {
        const value = this.resolveValue(step.value, flow);
        await page.locator(step.selector).first().fill(value, { timeout: 10_000 });
        return step.secret ? 'filled (secret)' : `filled`;
      }
      case 'waitFor':
        if (step.selector) await page.locator(step.selector).first().waitFor({ timeout: 15_000 });
        else if (step.ms) await page.waitForTimeout(step.ms);
        return 'waited';
      case 'assertText': {
        const ok = await page.getByText(step.text, { exact: false }).first().isVisible({ timeout: 10_000 }).catch(() => false);
        if (!ok) throw new Error(`assertText failed: "${step.text}" not visible`);
        return 'asserted';
      }
      case 'screenshot': {
        mkdirSync(this.artifactsDir, { recursive: true });
        const path = join(this.artifactsDir, `${flow.name}-${index + 1}-${step.label}.png`);
        await page.screenshot({ path });
        return path;
      }
      case 'advanceQueue': {
        for (let a = 0; a < step.maxAdvances; a++) {
          const stillQueued = await page.locator(step.queueSelector).first().isVisible({ timeout: 1_000 }).catch(() => false);
          if (!stillQueued) return `cleared queue after ${a} advance(s)`;
          await page.locator(step.advanceSelector).first().click({ timeout: 10_000 }).catch(() => undefined);
          await page.waitForTimeout(step.pollMs);
        }
        return `still queued after ${step.maxAdvances} advances`;
      }
      case 'enterPayment': {
        const pf = flow.payment_fixture;
        if (!pf) throw new Error('enterPayment requires a payment_fixture on the flow');
        await page.locator(step.cardSelector).first().fill(pf.card, { timeout: 10_000 });
        await page.locator(step.expirySelector).first().fill(pf.expiry, { timeout: 10_000 });
        await page.locator(step.cvcSelector).first().fill(pf.cvc, { timeout: 10_000 });
        if (step.submitSelector) await page.locator(step.submitSelector).first().click({ timeout: 10_000 });
        return 'payment entered';
      }
      case 'placeOrder': {
        await page.locator(step.selector).first().click({ timeout: 10_000 });
        if (step.confirmationSelector) {
          await page.locator(step.confirmationSelector).first().waitFor({ timeout: 15_000 });
          return 'order placed, confirmation visible';
        }
        return 'order placed';
      }
      case 'prompt': {
        const res = await this.promptHandler({ page, instruction: step.instruction, sensitive: step.sensitive });
        if (!res.ok) throw new Error(res.summary);
        return res.summary;
      }
    }
  }

  /** Resolve $card/$expiry/$cvc references against the flow's payment fixture. */
  private resolveValue(value: string, flow: Flow): string {
    if (!value.startsWith('$') || !flow.payment_fixture) return value;
    const key = value.slice(1) as keyof NonNullable<Flow['payment_fixture']>;
    return flow.payment_fixture[key] ?? value;
  }
}
