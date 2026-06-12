import { Store } from '@pokebot/persistence';
import { metrics } from '@pokebot/observability';
import { buildSimulationReport, formatReport } from './index.js';

const dbPath = process.argv[2] ?? 'data/pokebot.sqlite';
const store = new Store(dbPath);
// eslint-disable-next-line no-console
console.log(formatReport(buildSimulationReport(store, metrics)));
store.close();
