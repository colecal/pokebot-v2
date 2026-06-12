import { PolicyEngine } from '@pokebot/policy-engine';
import {
  AdapterRegistry,
  createApprovedApiAdapter,
  createMockPokeMallAdapter,
  createOwnedStoreAdapter,
  createThirdPartyAdapters,
  type OwnedStoreConfig,
} from '@pokebot/retailer-adapters';
import {
  ConsoleChannel,
  DesktopChannel,
  DiscordStubChannel,
  EmailStubChannel,
  Notifier,
} from '@pokebot/notifications';
import { AgentStatusHub, Logger, MetricsRegistry, metrics as defaultMetrics } from '@pokebot/observability';
import { Store } from '@pokebot/persistence';
import { AgentOrchestrator, type OrchestratorOptions } from './orchestrator.js';

export interface RuntimeConfig {
  dbPath?: string;
  logFile?: string;
  silentLogs?: boolean;
  mockRetailerUrl?: string;
  ownedStores?: OwnedStoreConfig[];
  orchestrator?: OrchestratorOptions;
  /** Share a status hub (so a dashboard in the same process sees live updates). */
  statusHub?: AgentStatusHub;
}

export interface Runtime {
  orchestrator: AgentOrchestrator;
  registry: AdapterRegistry;
  engine: PolicyEngine;
  store: Store;
  notifier: Notifier;
  logger: Logger;
  metrics: MetricsRegistry;
  statusHub: AgentStatusHub;
}

/** Wires the full agent runtime with default adapters and channels. */
export function createRuntime(config: RuntimeConfig = {}): Runtime {
  const logger = new Logger({ filePath: config.logFile ?? 'artifacts/logs/agent.jsonl', silent: config.silentLogs });
  const store = new Store(config.dbPath ?? 'data/pokebot.sqlite');
  const engine = new PolicyEngine();
  const metrics = defaultMetrics;

  const registry = new AdapterRegistry();
  registry.register(createMockPokeMallAdapter(config.mockRetailerUrl));
  registry.register(createApprovedApiAdapter());
  for (const adapter of createThirdPartyAdapters()) registry.register(adapter);
  for (const owned of config.ownedStores ?? []) registry.register(createOwnedStoreAdapter(owned));

  const notifier = new Notifier(store, logger);
  notifier.register(new ConsoleChannel(logger));
  notifier.register(new DesktopChannel());
  notifier.register(new EmailStubChannel(logger));
  notifier.register(new DiscordStubChannel(logger));

  const statusHub = config.statusHub ?? new AgentStatusHub();
  const orchestrator = new AgentOrchestrator({ registry, engine, store, notifier, logger, metrics, statusHub }, config.orchestrator);
  return { orchestrator, registry, engine, store, notifier, logger, metrics, statusHub };
}
