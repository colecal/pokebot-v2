import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { createInterface, type Interface } from 'node:readline/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { FlowSchema, describeStep, type Flow, type Step } from './flow.js';
import { FlowRunner } from './runner.js';
import type { PromptHandler } from './prompt-handler.js';

const HELP = `
Interactive flow builder — type a command to append (and run) a step:

  goto <url>                       navigate
  click <selector>                 click by selector
  clicktext <text>                 click by visible text
  fill <selector> <value>          fill a field ($card/$expiry/$cvc resolve from fixture)
  secret <selector> <value>        fill, masked in the saved flow
  wait <selector|ms>               wait for a selector or N ms
  assert <text>                    assert text is visible
  shot <label>                     screenshot
  queue <advanceSel> <queueSel>    advance a queue until it disappears   [sensitive]
  pay <cardSel> <expSel> <cvcSel> [submitSel]    enter payment fixture    [sensitive]
  place <selector> [confirmSel]    place the order                       [sensitive]
  prompt <instruction>             let the prompt handler act on this page
  promptx <instruction>            same, marked sensitive

  fixture <card> <expiry> <cvc>    set the payment fixture for this flow
  own                              mark target as one you control (enables sensitive steps off-localhost)
  list                             show steps
  undo                             remove the last step
  run                              replay all steps from the start in a fresh page
  save [path]                      write the flow to JSON
  help                             this text
  quit                             save-prompt and exit
`;

export interface BuilderOptions {
  name: string;
  baseUrl: string;
  headless?: boolean;
  promptHandler?: PromptHandler;
  /** Provide IO for tests; defaults to stdin/stdout. */
  io?: Interface;
}

/**
 * Launches a (headed) browser and an interactive REPL. Each command appends a
 * step AND executes it immediately against the live page, so you build the flow
 * by doing it and watching it work, then `save` to JSON.
 */
export class FlowBuilder {
  private flow: Flow;
  private browser!: Browser;
  private page!: Page;
  private runner: FlowRunner;
  private savedPath?: string;

  constructor(private readonly opts: BuilderOptions) {
    this.flow = FlowSchema.parse({ version: 1, name: opts.name, target: { base_url: opts.baseUrl, i_own_this: false }, steps: [] });
    this.runner = new FlowRunner({ promptHandler: opts.promptHandler });
  }

  static loadFlow(path: string): Flow {
    return FlowSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  }

  async start(): Promise<Flow> {
    this.browser = await chromium.launch({ headless: this.opts.headless ?? false });
    this.page = await (await this.browser.newContext()).newPage();
    await this.page.goto(this.flow.target.base_url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);

    const rl = this.opts.io ?? createInterface({ input: process.stdin, output: process.stdout });
    // eslint-disable-next-line no-console
    console.log(`\nBuilding flow "${this.flow.name}" against ${this.flow.target.base_url}`);
    // eslint-disable-next-line no-console
    console.log(HELP);

    try {
      for (;;) {
        const line = (await rl.question('flow> ')).trim();
        if (!line) continue;
        if (line === 'quit' || line === 'exit') break;
        const done = await this.handle(line);
        if (done) break;
      }
    } finally {
      if (!this.opts.io) rl.close();
      await this.browser.close().catch(() => undefined);
    }
    return this.flow;
  }

  /** Parse one REPL line into a step (or meta command). Returns true to exit. */
  async handle(line: string): Promise<boolean> {
    const [cmd, ...rest] = line.split(/\s+/);
    const arg = rest.join(' ');
    const log = (m: string): void => {
      // eslint-disable-next-line no-console
      console.log(m);
    };

    try {
      switch (cmd) {
        case 'help':
          log(HELP);
          return false;
        case 'list':
          log(this.flow.steps.length ? this.flow.steps.map((s, i) => describeStep(s, i)).join('\n') : '(no steps yet)');
          return false;
        case 'undo':
          this.flow.steps.pop();
          log(`now ${this.flow.steps.length} step(s)`);
          return false;
        case 'own':
          this.flow.target.i_own_this = true;
          log('target marked as owned (sensitive steps enabled with proof token off-localhost)');
          return false;
        case 'fixture':
          this.flow.payment_fixture = { card: rest[0]!, expiry: rest[1]!, cvc: rest[2]! };
          log('payment fixture set');
          return false;
        case 'run':
          await this.replay();
          return false;
        case 'save':
          this.save(rest[0]);
          return false;
        default: {
          const step = this.parseStep(cmd!, rest, arg);
          if (!step) {
            log(`unknown command "${cmd}" — type help`);
            return false;
          }
          await this.addAndRun(step);
          return false;
        }
      }
    } catch (err) {
      log(`! ${String(err)}`);
      return false;
    }
  }

  private parseStep(cmd: string, rest: string[], arg: string): Step | undefined {
    switch (cmd) {
      case 'goto':
        return { type: 'goto', url: rest[0]! };
      case 'click':
        return { type: 'click', selector: arg };
      case 'clicktext':
        return { type: 'click', text: arg };
      case 'fill':
        return { type: 'fill', selector: rest[0]!, value: rest.slice(1).join(' '), secret: false };
      case 'secret':
        return { type: 'fill', selector: rest[0]!, value: rest.slice(1).join(' '), secret: true };
      case 'wait':
        return /^\d+$/.test(rest[0] ?? '') ? { type: 'waitFor', ms: Number(rest[0]) } : { type: 'waitFor', selector: arg };
      case 'assert':
        return { type: 'assertText', text: arg };
      case 'shot':
        return { type: 'screenshot', label: rest[0] ?? 'step' };
      case 'queue':
        return { type: 'advanceQueue', advanceSelector: rest[0]!, queueSelector: rest[1]!, maxAdvances: 20, pollMs: 1000 };
      case 'pay':
        return { type: 'enterPayment', cardSelector: rest[0]!, expirySelector: rest[1]!, cvcSelector: rest[2]!, submitSelector: rest[3] };
      case 'place':
        return { type: 'placeOrder', selector: rest[0]!, confirmationSelector: rest[1] };
      case 'prompt':
        return { type: 'prompt', instruction: arg, sensitive: false };
      case 'promptx':
        return { type: 'prompt', instruction: arg, sensitive: true };
      default:
        return undefined;
    }
  }

  private async addAndRun(step: Step): Promise<void> {
    const index = this.flow.steps.length;
    const detail = await this.runner.execute(this.page, step, this.flow, index);
    this.flow.steps.push(step);
    // eslint-disable-next-line no-console
    console.log(`  ✓ ${describeStep(step, index)}${detail ? ` — ${detail}` : ''}`);
  }

  private async replay(): Promise<void> {
    // eslint-disable-next-line no-console
    console.log('replaying flow in a fresh page…');
    const result = await this.runner.run(this.flow);
    for (const r of result.steps) {
      // eslint-disable-next-line no-console
      console.log(`  ${r.status === 'ok' ? '✓' : r.status === 'paused' ? '⏸' : '✗'} ${describeStep(r.step, r.index)}${r.detail ? ` — ${r.detail}` : ''}`);
    }
    // eslint-disable-next-line no-console
    console.log(result.completed ? 'replay completed' : `replay stopped (${result.authorized.authorized ? '' : 'unauthorized target: ' + result.authorized.reason})`);
  }

  save(path?: string): void {
    this.savedPath = path ?? this.savedPath ?? `flows/${this.flow.name}.json`;
    const dir = this.savedPath.split('/').slice(0, -1).join('/');
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(this.savedPath, JSON.stringify(this.flow, null, 2));
    // eslint-disable-next-line no-console
    console.log(`saved ${this.flow.steps.length} step(s) to ${this.savedPath}`);
  }

  get currentFlow(): Flow {
    return this.flow;
  }
}
