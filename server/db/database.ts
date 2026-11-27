import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'cashback.sqlite');

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, {recursive: true});
  }

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  runMigrations(db);
  dbInstance = db;
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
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

    CREATE TABLE IF NOT EXISTS admin_auth (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      claimed_at TEXT NOT NULL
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
  `);

  seedProviderMetadata(db);
}

function seedProviderMetadata(db: Database.Database): void {
  const now = new Date().toISOString();
  const upsert = db.prepare(`
    INSERT INTO providers (
      id, name, tier, enabled, data_origin, capabilities_json, supported_domains_json, note, updated_at
    ) VALUES (
      @id, @name, @tier, @enabled, @data_origin, @capabilities_json, @supported_domains_json, @note, @updated_at
    )
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      tier = excluded.tier,
      data_origin = excluded.data_origin,
      capabilities_json = excluded.capabilities_json,
      supported_domains_json = excluded.supported_domains_json,
      note = excluded.note,
      updated_at = excluded.updated_at
  `);

  const defaults = [
    {
      id: 'jd',
      name: '京东联盟',
      tier: 'P0',
      enabled: 1,
      data_origin: 'provider_api',
      capabilities_json: JSON.stringify({
        detect: true,
        resolve: true,
        convert: true,
        orderSync: true,
        commissionEstimate: false,
        deepLink: true,
      }),
      supported_domains_json: JSON.stringify([
        'item.jd.com',
        'item.m.jd.com',
        'npcitem.jd.hk',
        'u.jd.com',
        '3.cn',
        'pro.jd.com',
        'pro.m.jd.com',
      ]),
      note: 'P0 真实联盟适配器（jd.union.open.promotion.common.get / order.row.query）；需在服务端环境变量配置真实凭证。',
      updated_at: now,
    },
    {
      id: 'sandbox',
      name: '沙箱验证平台',
      tier: 'TEST',
      enabled: 1,
      data_origin: 'sandbox_test',
      capabilities_json: JSON.stringify({
        detect: true,
        resolve: true,
        convert: true,
        orderSync: true,
        commissionEstimate: true,
        deepLink: true,
      }),
      supported_domains_json: JSON.stringify([
        'demo-mall.example',
        'cashback-test.local',
      ]),
      note: 'FR-04 契约测试与幂等账本验证专用 Provider；所有记录标记为 sandbox_test，绝不计入真实联盟收益。',
      updated_at: now,
    },
    {
      id: 'taobao',
      name: '淘宝 / 天猫联盟',
      tier: 'P1',
      enabled: 0,
      data_origin: 'provider_api',
      capabilities_json: JSON.stringify({
        detect: true,
        resolve: false,
        convert: false,
        orderSync: false,
        commissionEstimate: false,
        deepLink: false,
      }),
      supported_domains_json: JSON.stringify([
        'item.taobao.com',
        'detail.tmall.com',
        'm.tb.cn',
        'e.tb.cn',
        's.click.taobao.com',
      ]),
      note: 'P4 阶段计划接入；当前仅识别链接并降级返回原链接，避免伪装转链成功。',
      updated_at: now,
    },
    {
      id: 'pdd',
      name: '拼多多 / 多多进宝',
      tier: 'P1',
      enabled: 0,
      data_origin: 'provider_api',
      capabilities_json: JSON.stringify({
        detect: true,
        resolve: false,
        convert: false,
        orderSync: false,
        commissionEstimate: false,
        deepLink: false,
      }),
      supported_domains_json: JSON.stringify([
        'mobile.yangkeduo.com',
        'yangkeduo.com',
        'p.pinduoduo.com',
      ]),
      note: 'P5 阶段计划接入；当前仅识别链接并降级返回原链接。',
      updated_at: now,
    },
  ];

  const tx = db.transaction(() => {
    for (const row of defaults) {
      upsert.run(row);
    }
  });
  tx();
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
