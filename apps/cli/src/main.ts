import { createInterface } from 'node:readline/promises';
import { createRuntime, formatHandoffPanel, type HandoffHandler } from '@pokebot/agent-orchestrator';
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
  pokebot run --watchlist <file> [--db <path>] [--headed] [--interactive] [--promo <code>] [--polls <n>]
  pokebot report [--db <path>]
  pokebot recover --watchlist <file> [--db <path>]   # close out interrupted attempts, then re-run

Modes are configured per watchlist item (mode: sandbox_autonomous |
owned_store_autonomous | approved_api_autonomous | third_party_user_assisted).
Autonomous checkout only ever runs against mock retailers, proof-of-controlled
owned stores, or scoped official APIs. Third-party retailers always pause for
a human at login/CAPTCHA/queue/payment/purchase.`;

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const dbPath = (flags.get('db') as string) ?? 'data/pokebot.sqlite';

  if (command === 'help' || command === '--help') {
    // eslint-disable-next-line no-console
    console.log(HELP);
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
