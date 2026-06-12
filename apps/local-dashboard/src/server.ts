import { AgentStatusHub, metrics } from '@pokebot/observability';
import { Store } from '@pokebot/persistence';
import { createDashboardApp } from './app.js';

/**
 * Standalone dashboard over an existing SQLite database. Shows persisted
 * attempts/orders/decisions and serves /metrics. For LIVE agent cards, run
 * `npm run watch` instead, which mounts the same dashboard in-process with the
 * supervisor so it shares the status hub.
 */
const PORT = Number(process.env.DASHBOARD_PORT ?? 4320);
const DB_PATH = process.env.POKEBOT_DB ?? 'data/pokebot.sqlite';

const store = new Store(DB_PATH);
const hub = new AgentStatusHub(); // empty in standalone mode
const app = createDashboardApp({ hub, store, metrics });

app.listen(PORT, '127.0.0.1', () => {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ msg: 'dashboard listening (standalone, persisted view)', url: `http://127.0.0.1:${PORT}` }));
});
