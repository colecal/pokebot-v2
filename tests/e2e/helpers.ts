import { createRuntime, type Runtime, type RuntimeConfig } from '@pokebot/agent-orchestrator';
import { parseWatchlist, type WatchlistFile } from '@pokebot/watchlists';

export const MOCK_URL = 'http://127.0.0.1:4310';

export function testRuntime(config: Partial<RuntimeConfig> = {}): Runtime {
  return createRuntime({
    dbPath: ':memory:',
    silentLogs: true,
    logFile: 'artifacts/logs/e2e.jsonl',
    mockRetailerUrl: MOCK_URL,
    ...config,
    orchestrator: {
      headless: true,
      artifactsDir: 'artifacts/screenshots',
      handoffHandler: async () => 'skipped',
      ...config.orchestrator,
    },
  });
}

export function watchlistFor(items: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): WatchlistFile {
  return parseWatchlist(JSON.stringify({ version: 1, items, ...extra }), 'json');
}

export function sandboxItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'e2e-item',
    product_name: '151 Elite Trainer Box',
    keywords: ['151', 'elite trainer box'],
    retailer_ids: ['mock_pokemall'],
    max_price: 60,
    max_quantity: 1,
    priority: 1,
    mode: 'sandbox_autonomous',
    notification_channels: ['console'],
    spending_limit: 120,
    ...overrides,
  };
}

export async function resetMockRetailer(): Promise<void> {
  await fetch(`${MOCK_URL}/__admin/reset`, { method: 'POST' });
}
