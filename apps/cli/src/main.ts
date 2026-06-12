import { FlowBuilder, FlowRunner, authorizeTarget, describeStep } from '@pokebot/flow-builder';
import { AgentStatusHub, Logger, metrics } from '@pokebot/observability';
import { Store } from '@pokebot/persistence';
import { createDashboardApp } from '@pokebot/local-dashboard';

function parseArgs(argv: string[]): { command: string; positional: string[]; flags: Map<string, string | boolean> } {
  const [command = 'help', ...rest] = argv;
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (next && !next.startsWith('--')) {
        flags.set(key, next);
        i++;
      } else {
        flags.set(key, true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { command, positional, flags };
}

const HELP = `pokebot — interactive Playwright automation builder

Automation is authored as a FLOW: an ordered list of steps you program
interactively in a live browser (click, fill, wait, advance queue, enter
payment, place order, or hand a page to Claude+Playwright via a prompt step).

Usage:
  pokebot build --name <name> --url <baseUrl> [--headless]
      Launch a browser + REPL; each command appends and runs a step, then 'save'.

  pokebot run <flow.json> [--headless] [--dashboard] [--port 4320]
      Replay a saved flow. With --dashboard, serve a live view of each step.

  pokebot show <flow.json>
      Print the steps and the authorization status of the target.

Autonomous purchase steps (advance queue / payment / place order) run freely
against localhost and sandboxes; against an external host they require you to
declare ownership (the 'own' command) and set POKEBOT_FLOW_TOKEN.`;

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));

  if (command === 'help' || command === '--help') {
    // eslint-disable-next-line no-console
    console.log(HELP);
    return;
  }

  if (command === 'build') {
    const name = (flags.get('name') as string) ?? `flow-${Date.now()}`;
    const url = flags.get('url') as string | undefined;
    if (!url) throw new Error('--url <baseUrl> is required');
    const builder = new FlowBuilder({ name, baseUrl: url, headless: Boolean(flags.get('headless')) });
    const flow = await builder.start();
    // eslint-disable-next-line no-console
    console.log(`\nFinished. Flow "${flow.name}" has ${flow.steps.length} step(s).`);
    return;
  }

  if (command === 'show') {
    const path = positional[0];
    if (!path) throw new Error('usage: pokebot show <flow.json>');
    const flow = FlowBuilder.loadFlow(path);
    const auth = authorizeTarget(flow);
    // eslint-disable-next-line no-console
    console.log(`Flow "${flow.name}" → ${flow.target.base_url}`);
    // eslint-disable-next-line no-console
    console.log(`Authorization: ${auth.authorized ? 'AUTHORIZED' : 'NOT AUTHORIZED'} — ${auth.reason}\n`);
    // eslint-disable-next-line no-console
    console.log(flow.steps.map((s, i) => describeStep(s, i)).join('\n') || '(no steps)');
    return;
  }

  if (command === 'run') {
    const path = positional[0];
    if (!path) throw new Error('usage: pokebot run <flow.json> [--dashboard]');
    const flow = FlowBuilder.loadFlow(path);
    const logger = new Logger({ filePath: 'artifacts/logs/flow.jsonl' });
    const hub = new AgentStatusHub();

    let close: (() => void) | undefined;
    if (flags.get('dashboard')) {
      const port = Number(flags.get('port') ?? 4320);
      const store = new Store(':memory:');
      const server = createDashboardApp({ hub, store, metrics }).listen(port, '127.0.0.1', () => {
        // eslint-disable-next-line no-console
        console.log(`\n  📊 Live flow dashboard: http://127.0.0.1:${port}\n`);
      });
      close = () => {
        server.close();
        store.close();
      };
    }

    const runner = new FlowRunner({ headless: !flags.get('headed'), statusHub: hub, onUnauthorized: () => 'pause' });
    const result = await runner.run(flow);

    // eslint-disable-next-line no-console
    console.log(`\nAuthorization: ${result.authorized.authorized ? 'AUTHORIZED' : 'NOT AUTHORIZED'} — ${result.authorized.reason}\n`);
    for (const r of result.steps) {
      const mark = r.status === 'ok' ? '✓' : r.status === 'paused' ? '⏸ (needs authorized target / human)' : r.status === 'skipped' ? '↷' : '✗';
      // eslint-disable-next-line no-console
      console.log(`  ${mark} ${describeStep(r.step, r.index)}${r.detail ? ` — ${r.detail}` : ''}`);
    }
    // eslint-disable-next-line no-console
    console.log(result.completed ? '\nFlow completed.' : '\nFlow stopped before completion.');
    logger.info('flow run finished', { flow: flow.name, completed: result.completed });

    if (close && flags.get('dashboard') && flags.get('keep-alive')) {
      // eslint-disable-next-line no-console
      console.log('Dashboard still live — press Ctrl+C to exit.');
    } else {
      close?.();
    }
    return;
  }

  throw new Error(`Unknown command "${command}". Run "pokebot help".`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(String(err));
  process.exitCode = 1;
});
