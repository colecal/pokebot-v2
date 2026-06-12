export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  retailer_id TEXT NOT NULL,
  sku TEXT,
  name TEXT NOT NULL,
  url TEXT,
  last_price_cents INTEGER,
  last_availability TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlists (
  id TEXT PRIMARY KEY,
  product_name TEXT NOT NULL,
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS retailer_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  retailer_id TEXT NOT NULL,
  product_id TEXT,
  availability TEXT,
  price_cents INTEGER,
  raw_json TEXT,
  trace_id TEXT,
  captured_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shopping_attempts (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  watchlist_id TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  state TEXT NOT NULL,
  state_history_json TEXT NOT NULL DEFAULT '[]',
  outcome TEXT,
  outcome_detail TEXT,
  total_cents INTEGER,
  quantity INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_states (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  items_json TEXT NOT NULL,
  total_cents INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS policy_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  attempted_action TEXT NOT NULL,
  allowed INTEGER NOT NULL,
  policy_rule_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  recommended_safe_alternative TEXT,
  detail_json TEXT
);

CREATE TABLE IF NOT EXISTS user_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL,
  approval_type TEXT NOT NULL,
  granted INTEGER NOT NULL,
  granted_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  trace_id TEXT,
  sent_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mock_orders (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  confirmation_number TEXT,
  items_json TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  payment_fixture_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS metrics_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_json TEXT NOT NULL,
  captured_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_state ON shopping_attempts(state);
CREATE INDEX IF NOT EXISTS idx_decisions_trace ON policy_decisions(trace_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_retailer ON retailer_snapshots(retailer_id, captured_at);
`;
