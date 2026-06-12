import express from 'express';
import type { AgentStatusHub, MetricsRegistry } from '@pokebot/observability';
import { buildSimulationReport } from '@pokebot/evaluation';
import type { Store } from '@pokebot/persistence';
import { DASHBOARD_HTML } from './ui.js';

export interface DashboardDeps {
  hub: AgentStatusHub;
  store: Store;
  metrics: MetricsRegistry;
}

/**
 * Builds the dashboard express app. When mounted in the same process as the
 * supervisor it streams live per-agent status over SSE; the persisted views
 * (attempts/orders/decisions/report/metrics) work either way.
 */
export function createDashboardApp(deps: DashboardDeps): express.Express {
  const { hub, store, metrics } = deps;
  const app = express();

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.get('/', (_req, res) => res.type('html').send(DASHBOARD_HTML));

  // Live agent stream (Server-Sent Events).
  app.get('/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');

    const snapshot = hub.snapshot();
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

    const unsubscribe = hub.subscribe((msg) => {
      res.write(`event: ${msg.kind}\ndata: ${JSON.stringify(msg)}\n\n`);
    });
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 15_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  app.get('/api/agents', (_req, res) => res.json(hub.snapshot()));

  app.get('/api/report', (_req, res) => res.json(buildSimulationReport(store, metrics)));

  app.get('/api/decisions', (req, res) => res.json(store.listPolicyDecisions(req.query.trace_id as string | undefined)));

  app.get('/api/orders', (_req, res) => res.json(store.listOrders()));

  app.get('/metrics', (_req, res) => res.type('text/plain').send(metrics.toPrometheus()));

  return app;
}
