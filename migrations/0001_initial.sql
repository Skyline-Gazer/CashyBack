-- CashyBack D1 schema (v1)

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tier TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  data_origin TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  supported_domains_json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  last_probe_at TEXT,
  last_probe_status TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversions (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  source TEXT NOT NULL,
  material_summary TEXT NOT NULL,
  material_id TEXT,
  original_url TEXT,
  promotion_url TEXT,
  deep_link TEXT,
  status TEXT NOT NULL,
  error_code TEXT,
  estimated_commission_minor INTEGER,
  currency TEXT NOT NULL DEFAULT 'CNY',
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversions_created_at ON conversions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversions_platform ON conversions(platform);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  provider_order_id TEXT NOT NULL,
  provider_order_line_id TEXT NOT NULL,
  source TEXT NOT NULL,
  item_title TEXT NOT NULL,
  sku_id TEXT,
  raw_status TEXT NOT NULL,
  normalized_status TEXT NOT NULL,
  paid_amount_minor INTEGER NOT NULL DEFAULT 0,
  estimated_commission_minor INTEGER NOT NULL DEFAULT 0,
  settled_commission_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  scale INTEGER NOT NULL DEFAULT 100,
  ordered_at TEXT NOT NULL,
  settled_at TEXT,
  raw_summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(provider_id, provider_order_line_id)
);

CREATE INDEX IF NOT EXISTS idx_orders_provider_status ON orders(provider_id, normalized_status);
CREATE INDEX IF NOT EXISTS idx_orders_ordered_at ON orders(ordered_at DESC);

CREATE TABLE IF NOT EXISTS order_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  provider_id TEXT NOT NULL,
  provider_order_line_id TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  previous_estimated_minor INTEGER NOT NULL,
  new_estimated_minor INTEGER NOT NULL,
  previous_settled_minor INTEGER NOT NULL,
  new_settled_minor INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sync_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  source TEXT NOT NULL,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  watermark TEXT,
  status TEXT NOT NULL,
  fetched_count INTEGER NOT NULL DEFAULT 0,
  upserted_count INTEGER NOT NULL DEFAULT 0,
  adjusted_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_state_provider ON sync_state(provider_id, created_at DESC);

CREATE TABLE IF NOT EXISTS provider_sync_cursor (
  provider_id TEXT PRIMARY KEY,
  cursor_end_iso TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  detail TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_events_created_at ON security_events(created_at DESC);

CREATE TABLE IF NOT EXISTS daily_quota (
  day_key TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL DEFAULT 0
);