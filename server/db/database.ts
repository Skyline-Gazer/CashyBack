import {getDb} from './context.ts';

export async function ensureSchemaAndSeed(): Promise<void> {
  const db = getDb();
  // Migrations are applied via wrangler; seed idempotent provider metadata on first request.
  await seedProviderMetadata(db);
}

async function seedProviderMetadata(db: D1Database): Promise<void> {
  const now = new Date().toISOString();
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
        're.jd.com',
      ]),
      note: 'P0 真实联盟适配器；凭证来自 Worker Secret JD_CONFIG。',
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
      supported_domains_json: JSON.stringify(['demo-mall.example', 'cashback-test.local']),
      note: '开发/契约测试专用；sandbox_test 不计入真实联盟收益。',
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
      note: '计划接入；当前仅识别链接并降级。',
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
      note: '计划接入；当前仅识别链接并降级。',
      updated_at: now,
    },
  ];

  const stmt = db.prepare(`
    INSERT INTO providers (
      id, name, tier, enabled, data_origin, capabilities_json, supported_domains_json, note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      tier = excluded.tier,
      data_origin = excluded.data_origin,
      capabilities_json = excluded.capabilities_json,
      supported_domains_json = excluded.supported_domains_json,
      note = excluded.note,
      updated_at = excluded.updated_at
  `);

  const batch: D1PreparedStatement[] = defaults.map((row) =>
    stmt.bind(
      row.id,
      row.name,
      row.tier,
      row.enabled,
      row.data_origin,
      row.capabilities_json,
      row.supported_domains_json,
      row.note,
      row.updated_at
    )
  );
  await db.batch(batch);
}