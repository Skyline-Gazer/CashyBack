import express from 'express';
import {z} from 'zod';
import type {
  AdminAuthStatusDTO,
  DataOrigin,
  OrderNormalizedStatus,
  PlatformId,
  SecurityEventDTO,
} from '../../src/shared/contracts.ts';
import {
  checkLoginRateLimit,
  claimInitialAdminPassword,
  clearLoginRateLimit,
  getAuthMode,
  isRequestAuthenticated,
  issueAdminToken,
  requireAdminAuth,
  verifyAdminPassword,
} from '../auth/adminAuth.ts';
import {getDb} from '../db/database.ts';
import {
  exportOrdersAsCsv,
  getLedgerSummary,
  listConversions,
  listOrders,
  listSyncHistory,
  recordSyncRun,
  upsertSyncedOrders,
} from '../ledger/ledgerService.ts';
import {
  getAdminProvidersStatus,
  getProviderById,
} from '../providers/registry.ts';
import {recordSecurityEvent} from '../security/guards.ts';

export const adminRouter = express.Router();

const REPO_URL = 'https://github.com/Skyline-Gazer/CashBack-Bot';

adminRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// --- Auth Endpoints (Status / One-Time Setup / Login) ---

adminRouter.get('/auth/status', (req, res) => {
  const mode = getAuthMode();
  const payload: AdminAuthStatusDTO = {
    authenticated: isRequestAuthenticated(req),
    authMode: mode.authMode,
    needsSetup: mode.needsSetup,
    repoUrl: REPO_URL,
  };
  res.json({ok: true, ...payload});
});

const PasswordBodySchema = z.object({
  password: z.string().min(1, '请输入密码').max(128),
});

adminRouter.post('/auth/setup', express.json({limit: '4kb'}), (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const parsed = PasswordBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ok: false, message: '请输入有效的管理员密码（至少 8 位）。'});
    return;
  }

  const claimed = claimInitialAdminPassword(parsed.data.password);
  if (!claimed.ok) {
    res.status(409).json({ok: false, message: claimed.error});
    return;
  }

  recordSecurityEvent('ADMIN_INITIAL_SETUP', 'Initial admin password claimed', ip);
  const session = issueAdminToken();
  res.status(201).json({
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
  });
});

adminRouter.post('/auth/login', express.json({limit: '4kb'}), (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkLoginRateLimit(ip)) {
    recordSecurityEvent('ADMIN_LOGIN_RATE_LIMITED', 'Too many login attempts', ip);
    res.status(429).json({
      ok: false,
      message: '登录尝试过于频繁，请 10 分钟后再试。',
    });
    return;
  }

  const parsed = PasswordBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ok: false, message: '请输入管理员密码。'});
    return;
  }

  if (!verifyAdminPassword(parsed.data.password)) {
    recordSecurityEvent('ADMIN_LOGIN_FAILED', 'Invalid admin password attempt', ip);
    res.status(401).json({ok: false, message: '管理员密码不正确。'});
    return;
  }

  clearLoginRateLimit(ip);
  const session = issueAdminToken();
  res.json({
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
  });
});

// --- All routes below require verified server-side admin authentication ---
adminRouter.use(requireAdminAuth);

function parseOrigin(raw: unknown): DataOrigin {
  return raw === 'sandbox_test' ? 'sandbox_test' : 'provider_api';
}

function parsePlatform(raw: unknown): PlatformId | 'all' {
  if (raw === 'jd' || raw === 'sandbox' || raw === 'taobao' || raw === 'pdd') {
    return raw;
  }
  return 'all';
}

function parseOrderStatus(raw: unknown): OrderNormalizedStatus | 'all' {
  if (
    raw === 'estimated' ||
    raw === 'pending' ||
    raw === 'settled' ||
    raw === 'invalidated'
  ) {
    return raw;
  }
  return 'all';
}

adminRouter.get('/ledger/summary', (req, res) => {
  const origin = parseOrigin(req.query.origin);
  const platform = parsePlatform(req.query.platform);
  const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : undefined;

  const totals = getLedgerSummary({origin, platform, from, to});
  res.json({ok: true, origin, totals});
});

adminRouter.get('/orders', (req, res) => {
  const origin = parseOrigin(req.query.origin);
  const platform = parsePlatform(req.query.platform);
  const status = parseOrderStatus(req.query.status);
  const limit = Number(req.query.limit || 100);

  const orders = listOrders({origin, platform, status, limit});
  res.json({ok: true, origin, orders});
});

adminRouter.get('/orders/:id/adjustments', (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    res.status(400).json({ok: false, message: '无效订单编号'});
    return;
  }
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, previous_status, new_status, previous_estimated_minor, new_estimated_minor,
              previous_settled_minor, new_settled_minor, reason, created_at
       FROM order_adjustments
       WHERE order_id = ?
       ORDER BY id DESC`
    )
    .all(orderId);
  res.json({ok: true, adjustments: rows});
});

adminRouter.get('/conversions', (req, res) => {
  const platform = parsePlatform(req.query.platform);
  const statusRaw = req.query.status;
  const status =
    statusRaw === 'converted' || statusRaw === 'failed' || statusRaw === 'ambiguous'
      ? statusRaw
      : 'all';
  const limit = Number(req.query.limit || 100);

  const conversions = listConversions({platform, status, limit});
  res.json({ok: true, conversions});
});

adminRouter.get('/providers', (_req, res) => {
  res.json({ok: true, providers: getAdminProvidersStatus()});
});

adminRouter.post('/providers/:id/probe', async (req, res) => {
  const id = req.params.id as PlatformId;
  const provider = getProviderById(id);
  if (!provider) {
    res.status(404).json({ok: false, message: '未找到指定平台适配器。'});
    return;
  }

  const probeResult = await provider.probe();
  const db = getDb();
  db.prepare(
    `UPDATE providers SET last_probe_at = ?, last_probe_status = ?, updated_at = ? WHERE id = ?`
  ).run(
    probeResult.checkedAt,
    probeResult.verificationState,
    probeResult.checkedAt,
    provider.id
  );

  res.json({ok: true, probe: probeResult});
});

const SyncBodySchema = z.object({
  providerId: z.enum(['jd', 'sandbox', 'taobao', 'pdd']),
  windowHours: z.number().min(1).max(168).optional(),
});

adminRouter.post('/sync', express.json({limit: '4kb'}), async (req, res) => {
  const parsed = SyncBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ok: false, message: '请选择有效的同步平台。'});
    return;
  }

  const provider = getProviderById(parsed.data.providerId);
  if (!provider) {
    res.status(404).json({ok: false, message: '未找到指定平台适配器。'});
    return;
  }

  const windowHours = parsed.data.windowHours ?? 24;
  const end = new Date();
  const start = new Date(end.getTime() - windowHours * 3600_000);
  const windowStart = start.toISOString();
  const windowEnd = end.toISOString();

  const syncResult = await provider.syncOrders(windowStart, windowEnd);

  let upsertedCount = 0;
  let adjustedCount = 0;
  if (syncResult.status === 'success' && syncResult.orders.length > 0) {
    const upsertStats = upsertSyncedOrders(provider.id, syncResult.orders);
    upsertedCount = upsertStats.upsertedCount;
    adjustedCount = upsertStats.adjustedCount;
  }

  const stateRecord = recordSyncRun({
    providerId: provider.id,
    source: syncResult.source,
    windowStart,
    windowEnd,
    watermark: syncResult.watermark,
    status: syncResult.status,
    fetchedCount: syncResult.orders.length,
    upsertedCount,
    adjustedCount,
    errorMessage: syncResult.errorMessage ?? null,
  });

  res.json({
    ok: syncResult.status === 'success',
    sync: stateRecord,
    message:
      syncResult.status === 'success'
        ? `同步完成：拉取 ${syncResult.orders.length} 条，新增 ${upsertedCount} 条，调账/状态更新 ${adjustedCount} 条（幂等去重）。`
        : syncResult.errorMessage || '同步未能完成。',
  });
});

adminRouter.get('/sync/history', (req, res) => {
  const limit = Number(req.query.limit || 25);
  res.json({ok: true, history: listSyncHistory(limit)});
});

adminRouter.get('/security-events', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, event_type, detail, ip_hash, created_at
       FROM security_events
       ORDER BY id DESC LIMIT 40`
    )
    .all() as Array<Record<string, unknown>>;

  const events: SecurityEventDTO[] = rows.map((r) => ({
    id: Number(r.id),
    eventType: String(r.event_type),
    detail: String(r.detail),
    ipHash: String(r.ip_hash),
    createdAt: String(r.created_at),
  }));

  res.json({ok: true, events});
});

adminRouter.get('/export', (req, res) => {
  const format = req.query.format === 'json' ? 'json' : 'csv';
  const origin = parseOrigin(req.query.origin);
  const platform = parsePlatform(req.query.platform);
  const status = parseOrderStatus(req.query.status);

  const orders = listOrders({origin, platform, status, limit: 500});
  const stamp = new Date().toISOString().slice(0, 10);

  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="cashback-orders-${origin}-${stamp}.json"`
    );
    res.send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          dataOrigin: origin,
          note: '不含任何平台密钥或敏感凭据',
          orders,
        },
        null,
        2
      )
    );
    return;
  }

  const csv = exportOrdersAsCsv(orders);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="cashback-orders-${origin}-${stamp}.csv"`
  );
  res.send(`\uFEFF${csv}`);
});
