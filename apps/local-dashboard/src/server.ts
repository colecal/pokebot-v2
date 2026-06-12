import express from 'express';
import { buildSimulationReport } from '@pokebot/evaluation';
import { metrics } from '@pokebot/observability';
import { Store } from '@pokebot/persistence';

const PORT = Number(process.env.DASHBOARD_PORT ?? 4320);
const DB_PATH = process.env.POKEBOT_DB ?? 'data/pokebot.sqlite';

const app = express();

function esc(s: unknown): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

/** Prometheus-style metrics endpoint. */
app.get('/metrics', (_req, res) => {
  res.type('text/plain').send(metrics.toPrometheus());
});

app.get('/api/report', (_req, res) => {
  const store = new Store(DB_PATH);
  res.json(buildSimulationReport(store, metrics));
  store.close();
});

app.get('/api/decisions', (req, res) => {
  const store = new Store(DB_PATH);
  res.json(store.listPolicyDecisions(req.query.trace_id as string | undefined));
  store.close();
});

app.get('/', (_req, res) => {
  const store = new Store(DB_PATH);
  const attempts = store.listAttempts();
  const decisions = store.listPolicyDecisions().slice(-50).reverse();
  const orders = store.listOrders();
  store.close();

  const attemptRows = attempts
    .map(
      (a) =>
        `<tr><td>${esc(a.id.slice(0, 16))}…</td><td>${esc(a.watchlist_id)}</td><td>${esc(a.retailer_id)}</td><td>${esc(a.mode)}</td><td>${esc(a.state)}</td><td>${esc(a.outcome ?? '')}</td><td>${a.total_cents != null ? '$' + (a.total_cents / 100).toFixed(2) : ''}</td></tr>`,
    )
    .join('');
  const decisionRows = decisions
    .map(
      (d) =>
        `<tr class="${d.allowed ? 'ok' : 'blocked'}"><td>${esc(d.timestamp)}</td><td>${esc(d.attempted_action)}</td><td>${d.allowed ? 'ALLOW' : 'BLOCK'}</td><td>${esc(d.policy_rule_id)}</td><td>${esc(d.retailer_id)}</td><td>${esc(d.reason)}</td></tr>`,
    )
    .join('');
  const orderRows = orders
    .map((o) => `<tr><td>${esc(o.confirmation_number)}</td><td>${esc(o.retailer_id)}</td><td>$${(Number(o.total_cents) / 100).toFixed(2)}</td><td>${esc(o.created_at)}</td></tr>`)
    .join('');

  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>pokebot dashboard</title>
<style>body{font-family:system-ui;margin:2rem}table{border-collapse:collapse;width:100%;margin-bottom:2rem}td,th{border:1px solid #ddd;padding:.35rem;font-size:.85rem;text-align:left}tr.blocked{background:#fde8e8}tr.ok{background:#eefaf0}h2{margin-top:2rem}</style></head>
<body><h1>pokebot local dashboard</h1>
<p><a href="/metrics">/metrics</a> · <a href="/api/report">/api/report</a> · <a href="/api/decisions">/api/decisions</a></p>
<h2>Shopping attempts (${attempts.length})</h2>
<table><tr><th>id</th><th>watchlist</th><th>retailer</th><th>mode</th><th>state</th><th>outcome</th><th>total</th></tr>${attemptRows}</table>
<h2>Orders (${orders.length})</h2>
<table><tr><th>confirmation</th><th>retailer</th><th>total</th><th>at</th></tr>${orderRows}</table>
<h2>Recent policy decisions</h2>
<table><tr><th>at</th><th>action</th><th>verdict</th><th>rule</th><th>retailer</th><th>reason</th></tr>${decisionRows}</table>
</body></html>`);
});

app.listen(PORT, '127.0.0.1', () => {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ msg: 'dashboard listening', url: `http://127.0.0.1:${PORT}` }));
});
