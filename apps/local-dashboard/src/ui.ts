/** Self-contained dashboard UI (no build step): vanilla JS + EventSource. */
export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>pokebot — agent fleet</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #0d1117; color: #e6edf3; }
  header { padding: 1rem 1.5rem; border-bottom: 1px solid #30363d; display: flex; align-items: center; gap: 1rem; position: sticky; top: 0; background: #0d1117; z-index: 5; }
  header h1 { font-size: 1.1rem; margin: 0; }
  header .conn { font-size: .8rem; padding: .15rem .5rem; border-radius: 999px; border: 1px solid #30363d; }
  header .conn.live { color: #3fb950; border-color: #238636; }
  header .conn.down { color: #f85149; border-color: #da3633; }
  .layout { display: grid; grid-template-columns: 1fr 360px; gap: 1rem; padding: 1.25rem; }
  @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 1rem; align-content: start; }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 1rem; border-left: 4px solid #6e7681; }
  .card.monitoring { border-left-color: #58a6ff; }
  .card.cooldown { border-left-color: #8957e5; }
  .card.checkout { border-left-color: #d29922; }
  .card.handoff { border-left-color: #f0883e; box-shadow: 0 0 0 1px #f0883e33; }
  .card.done { border-left-color: #3fb950; }
  .card.blocked { border-left-color: #db61a2; }
  .card.error { border-left-color: #f85149; }
  .card h3 { margin: 0 0 .25rem; font-size: .95rem; }
  .row { display: flex; justify-content: space-between; font-size: .82rem; color: #8b949e; margin: .15rem 0; gap: .5rem; }
  .row b { color: #e6edf3; font-weight: 600; }
  .badge { display: inline-block; font-size: .7rem; text-transform: uppercase; letter-spacing: .04em; padding: .1rem .45rem; border-radius: 999px; background: #21262d; border: 1px solid #30363d; }
  .badge.handoff { background: #f0883e22; border-color: #f0883e; color: #f0883e; }
  .badge.done { background: #3fb95022; border-color: #3fb950; color: #3fb950; }
  .badge.error, .badge.blocked { background: #f8514922; border-color: #f85149; color: #f85149; }
  .cta { display: inline-block; margin-top: .6rem; padding: .4rem .7rem; border-radius: 6px; background: #f0883e; color: #0d1117; font-weight: 600; text-decoration: none; font-size: .82rem; }
  .panel { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 1rem; max-height: 80vh; overflow: auto; }
  .panel h2 { font-size: .9rem; margin: 0 0 .75rem; color: #8b949e; }
  .ev { font-size: .78rem; padding: .4rem 0; border-bottom: 1px solid #21262d; }
  .ev .t { color: #6e7681; font-size: .7rem; }
  .ev.in_stock .m, .ev.handoff .m { color: #f0883e; font-weight: 600; }
  .ev a { color: #58a6ff; }
  .empty { color: #6e7681; font-size: .85rem; padding: 2rem; text-align: center; }
  .stats { display: flex; gap: 1rem; font-size: .8rem; color: #8b949e; }
  .stats b { color: #e6edf3; }
</style>
</head>
<body>
<header>
  <h1>🤖 pokebot — agent fleet</h1>
  <span id="conn" class="conn down">connecting…</span>
  <div class="stats" id="stats"></div>
</header>
<div class="layout">
  <div id="grid" class="grid"><div class="empty">Waiting for agents… start a watch with <code>npm run watch</code>.</div></div>
  <div class="panel">
    <h2>Live events</h2>
    <div id="events"></div>
  </div>
</div>
<script>
  const agents = new Map();
  const grid = document.getElementById('grid');
  const eventsEl = document.getElementById('events');
  const statsEl = document.getElementById('stats');
  const conn = document.getElementById('conn');

  const money = (c) => (c == null ? '—' : '$' + (c / 100).toFixed(2));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function render() {
    if (agents.size === 0) return;
    const list = [...agents.values()].sort((a, b) => a.agentId.localeCompare(b.agentId));
    grid.innerHTML = list.map(cardHtml).join('');
    const counts = {};
    for (const a of list) counts[a.phase] = (counts[a.phase] || 0) + 1;
    statsEl.innerHTML = '<span><b>' + list.length + '</b> agents</span>' +
      Object.entries(counts).map(([k, v]) => '<span>' + k + ' <b>' + v + '</b></span>').join('');
  }

  function cardHtml(a) {
    const handoff = a.phase === 'handoff';
    const cta = handoff && a.productUrl
      ? '<a class="cta" href="' + esc(a.productUrl) + '" target="_blank" rel="noopener">Open & checkout →</a>'
      : '';
    return '<div class="card ' + esc(a.phase) + '">' +
      '<h3>' + esc(a.productName) + '</h3>' +
      '<div class="row"><span>' + esc(a.retailerName || a.retailerId) + '</span><span class="badge ' + esc(a.phase) + '">' + esc(a.phase) + '</span></div>' +
      '<div class="row"><span>mode</span><b>' + esc(a.mode) + '</b></div>' +
      '<div class="row"><span>state</span><b>' + esc(a.state) + '</b></div>' +
      '<div class="row"><span>availability</span><b>' + esc(a.availability || '—') + '</b></div>' +
      '<div class="row"><span>price</span><b>' + money(a.priceCents) + '</b></div>' +
      '<div class="row"><span>cycles</span><b>' + (a.cycles || 0) + '</b></div>' +
      (a.nextCheckAt ? '<div class="row"><span>next check</span><b class="cd" data-at="' + esc(a.nextCheckAt) + '">—</b></div>' : '') +
      (a.lastEvent ? '<div class="row"><span>last</span><b>' + esc(a.lastEvent) + '</b></div>' : '') +
      cta + '</div>';
  }

  function addEvent(e) {
    const div = document.createElement('div');
    div.className = 'ev ' + esc(e.type);
    div.innerHTML = '<div class="t">' + new Date(e.ts).toLocaleTimeString() + ' · ' + esc(e.agentId) + '</div>' +
      '<div class="m">' + esc(e.message) + (e.url ? ' <a href="' + esc(e.url) + '" target="_blank" rel="noopener">open</a>' : '') + '</div>';
    eventsEl.prepend(div);
    while (eventsEl.children.length > 100) eventsEl.lastChild.remove();
  }

  function upsert(s) { agents.set(s.agentId, s); render(); }

  setInterval(() => {
    document.querySelectorAll('.cd').forEach((el) => {
      const ms = new Date(el.dataset.at).getTime() - Date.now();
      el.textContent = ms <= 0 ? 'now' : Math.ceil(ms / 1000) + 's';
    });
  }, 1000);

  function connect() {
    const es = new EventSource('/events');
    es.addEventListener('open', () => { conn.textContent = 'live'; conn.className = 'conn live'; });
    es.addEventListener('error', () => { conn.textContent = 'reconnecting…'; conn.className = 'conn down'; });
    es.addEventListener('snapshot', (m) => {
      const snap = JSON.parse(m.data);
      for (const a of snap.agents) agents.set(a.agentId, a);
      render();
      for (const e of [...snap.events].reverse()) addEvent(e);
    });
    es.addEventListener('status', (m) => upsert(JSON.parse(m.data).status));
    es.addEventListener('event', (m) => addEvent(JSON.parse(m.data).event));
  }
  connect();
</script>
</body>
</html>`;
