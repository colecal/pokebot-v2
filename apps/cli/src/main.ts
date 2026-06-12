import { createInterface } from 'node:readline/promises';
import { createRuntime, formatHandoffPanel, Supervisor, type HandoffHandler } from '@pokebot/agent-orchestrator';
import { createDashboardApp } from '@pokebot/local-dashboard';
import { buildSimulationReport, formatReport } from '@pokebot/evaluation';
import { loadWatchlist } from '@pokebot/watchlists';

function parseArgs(argv: string[]): { command: string; flags: Map<string, string | boolean> } {
  const [command = 'help', ...rest] = argv;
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
    }
  }
  return { command, flags };
}

function interactiveHandoffHandler(): HandoffHandler {
  return async (req) => {
    // eslint-disable-next-line no-console
    console.log(formatHandoffPanel(req));
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('Type "done" once you completed the step manually, or press Enter to skip: ');
    rl.close();
    return answer.trim().toLowerCase() === 'done' ? 'completed' : 'skipped';
  };
}

const HELP = `pokebot — compliance-first autonomous shopping agent

Usage:
  pokebot watch --watchlist <file> [--port <n>] [--cooldown <seconds>] [--cycles <n>] [--headed] [--db <path>]
                                                 # run a fleet of monitoring agents + live dashboard
  pokebot run --watchlist <file> [--db <path>] [--headed] [--interactive] [--promo <code>] [--polls <n>]
  pokebot report [--db <path>]
  pokebot recover --watchlist <file> [--db <path>]   # close out interrupted attempts, then re-run

Modes are configured per watchlist item (mode: sandbox_autonomous |
owned_store_autonomous | approved_api_autonomous | third_party_user_assisted).
Autonomous checkout only ever runs against mock retailers, proof-of-controlled
owned stores, or scoped official APIs. Third-party retailers monitor stock and
hand off to a human at login/CAPTCHA/queue/payment/purchase.`;

async function runWatch(flags: Map<string, string | boolean>, dbPath: string): Promise<void> {
  const watchlistPath = flags.get('watchlist') as string | undefined;
  if (!watchlistPath) throw new Error('--watchlist <file> is required');
  const file = loadWatchlist(watchlistPath);
  const port = Number(flags.get('port') ?? 4320);

  const runtime = createRuntime({
    dbPath,
    orchestrator: {
      headless: !flags.get('headed'),
      artifactsDir: 'artifacts/screenshots',
      // In monitoring mode each cycle re-checks stock once; cooldown handles cadence.
      maxAvailabilityPolls: 1,
    },
  });
  runtime.orchestrator.recoverInterrupted();

  const app = createDashboardApp({ hub: runtime.statusHub, store: runtime.store, metrics: runtime.metrics });
  const server = app.listen(port, '127.0.0.1', () => {
    // eslint-disable-next-line no-console
    console.log(`\n  📊 Live dashboard: http://127.0.0.1:${port}\n`);
  });

  const cooldownSec = flags.get('cooldown') ? Number(flags.get('cooldown')) : undefined;
  const supervisor = new Supervisor(runtime.orchestrator, runtime.statusHub, runtime.logger, {
    cooldownMs: cooldownSec !== undefined ? cooldownSec * 1000 : undefined,
    maxCyclesPerAgent: flags.get('cycles') ? Number(flags.get('cycles')) : undefined,
    startStaggerMs: 200,
  });

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    // eslint-disable-next-line no-console
    console.log('\nStopping agents…');
    supervisor.stop();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const records = await supervisor.run(file);
  // eslint-disable-next-line no-console
  console.log('\n=== Fleet summary ===');
  for (const r of records) {
    // eslint-disable-next-line no-console
    console.log(`${r.itemId} @ ${r.retailerId} -> ${r.finalOutcome} (${r.cycles} cycle${r.cycles === 1 ? '' : 's'})`);
  }
  runtime.store.saveMetricsSnapshot(runtime.metrics.snapshot());

  if (flags.get('cycles') || cooldownSec !== undefined) {
    // Bounded run (tests/demos): close out and exit.
    server.close();
    runtime.store.close();
    return;
  }
  // Unbounded run: keep the dashboard alive after agents settle so you can inspect it.
  // eslint-disable-next-line no-console
  console.log('\nAgents settled. Dashboard still live — press Ctrl+C to exit.');
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const dbPath = (flags.get('db') as string) ?? 'data/pokebot.sqlite';

  if (command === 'help' || command === '--help') {
    // eslint-disable-next-line no-console
    console.log(HELP);
    return;
  }

  if (command === 'watch') {
    await runWatch(flags, dbPath);
    return;
  }

  if (command === 'report') {
    const { store, metrics } = createRuntime({ dbPath, silentLogs: true });
    // eslint-disable-next-line no-console
    console.log(formatReport(buildSimulationReport(store, metrics)));
    store.close();
    return;
  }

  if (command === 'run' || command === 'recover') {
    const watchlistPath = flags.get('watchlist') as string | undefined;
    if (!watchlistPath) throw new Error('--watchlist <file> is required');
    const file = loadWatchlist(watchlistPath);
    const runtime = createRuntime({
      dbPath,
      orchestrator: {
        headless: !flags.get('headed'),
        artifactsDir: 'artifacts/screenshots',
        promoCode: flags.get('promo') as string | undefined,
        maxAvailabilityPolls: Number(flags.get('polls') ?? 1),
        handoffHandler: flags.get('interactive') ? interactiveHandoffHandler() : undefined,
      },
    });

    const recovered = runtime.orchestrator.recoverInterrupted();
    if (recovered.length > 0) {
      runtime.logger.info('closed interrupted attempts from previous run', { count: recovered.length });
    }

    const summaries = await runtime.orchestrator.runWatchlist(file);
    // eslint-disable-next-line no-console
    console.log('\n=== Run summary ===');
    for (const s of summaries) {
      // eslint-disable-next-line no-console
      console.log(
        `${s.watchlistItemId} @ ${s.retailerId} [${s.mode}] -> ${s.outcome}${s.confirmationNumber ? ` (${s.confirmationNumber})` : ''}${s.detail ? ` — ${s.detail}` : ''}`,
      );
    }
    runtime.store.saveMetricsSnapshot(runtime.metrics.snapshot());
    // eslint-disable-next-line no-console
    console.log('\n' + formatReport(buildSimulationReport(runtime.store, runtime.metrics)));
    runtime.store.close();
    return;
  }

  throw new Error(`Unknown command "${command}". Run "pokebot help".`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(String(err));
  process.exitCode = 1;
});
