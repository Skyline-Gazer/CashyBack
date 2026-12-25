import {randomBytes} from 'node:crypto';
import {Hono} from 'hono';
import {z} from 'zod';
import type {
  CandidateLink,
  ConvertErrorResponse,
  ConvertSuccessResponse,
  DataOrigin,
  OrderNormalizedStatus,
  PlatformId,
  SecurityEventDTO,
} from '../src/shared/contracts.ts';
import {ConvertRequestSchema} from '../src/shared/contracts.ts';
import {getAuthMode, isAdminAuthenticated, requireAdminAuth} from './auth/accessAuth.ts';
import {bindWorkerContext} from './db/context.ts';
import {ensureSchemaAndSeed} from './db/database.ts';
import type {Env} from './env.ts';
import {
  exportOrdersAsCsv,
  getLedgerSummary,
  listConversions,
  listOrders,
  listSyncHistory,
  recordConversion,
} from './ledger/ledgerService.ts';
import {ProviderRegistry, REPO_URL} from './providers/registry.ts';
import {
  checkConvertRateAndQuota,
  detectForbiddenAttributionKeys,
  extractCandidateUrls,
  isForbiddenHostname,
  recordSecurityEvent,
  sanitizeMaterialSummary,
} from './security/guards.ts';
import {runManualProviderSync} from './sync/providerSync.ts';
import {getDb} from './db/context.ts';

type AccessVariables = {accessEmail?: string};
type AppEnv = {Bindings: Env; Variables: AccessVariables};

function clientIp(c: {req: {header: (n: string) => string | undefined}}): string {
  return (
    c.req.header('CF-Connecting-IP') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function parseOrigin(raw: string | undefined): DataOrigin {
  return raw === 'sandbox_test' ? 'sandbox_test' : 'provider_api';
}

function parsePlatform(raw: string | undefined): PlatformId | 'all' {
  if (raw === 'jd' || raw === 'sandbox' || raw === 'taobao' || raw === 'pdd') {
    return raw;
  }
  return 'all';
}

function parseOrderStatus(raw: string | undefined): OrderNormalizedStatus | 'all' {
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

export function createApp() {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    bindWorkerContext(c.env);
    await ensureSchemaAndSeed();
    c.header('Cache-Control', 'no-store');
    await next();
  });

  app.use('/api/v1/*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    await next();
  });

  const publicApi = new Hono<AppEnv>();

  publicApi.get('/providers', (c) => {
    const registry = new ProviderRegistry(c.env);
    return c.json({
      ok: true,
      providers: registry.getPublicInfo(),
      repoUrl: REPO_URL,
    });
  });

  publicApi.post('/convert', async (c) => {
    const startedAt = Date.now();
    const requestId = `req_${randomBytes(6).toString('hex')}`;
    const ip = clientIp(c);
    const registry = new ProviderRegistry(c.env);

    const quota = await checkConvertRateAndQuota(ip);
    if (!quota.allowed) {
      await recordSecurityEvent('RATE_LIMITED', quota.reason || 'Rate limit exceeded', ip);
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'RATE_LIMITED',
        message: quota.reason || '请求过于频繁，请稍后再试。',
        nextStep: '请等待 1 分钟后重试，或直接使用原商品链接访问。',
      };
      return c.json(body, 429);
    }

    let jsonBody: unknown;
    try {
      jsonBody = await c.req.json();
    } catch {
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'INVALID_REQUEST',
        message: 'JSON 请求体格式无法解析。',
        nextStep: '请仅提交 {"text": "分享文案或商品链接"}。',
      };
      return c.json(body, 400);
    }

    const forbiddenKeys = detectForbiddenAttributionKeys(jsonBody);
    if (forbiddenKeys.length > 0) {
      await recordSecurityEvent(
        'ATTRIBUTION_OVERRIDE_BLOCKED',
        `Rejected caller keys: ${forbiddenKeys.join(', ')}`,
        ip
      );
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'INVALID_REQUEST',
        message: '公开转链接口不支持自定义联盟身份、推广位或密钥参数。',
        nextStep: '请仅提交 {"text": "分享文案或商品链接"}，归因身份由服务端统一托管。',
      };
      return c.json(body, 400);
    }

    const parsedBody = ConvertRequestSchema.safeParse(jsonBody);
    if (!parsedBody.success) {
      const firstIssue = parsedBody.error.issues[0]?.message || '请求格式无效';
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'INVALID_REQUEST',
        message: firstIssue,
        nextStep: '请粘贴包含商品链接的文本后重试。',
      };
      return c.json(body, 400);
    }

    const {text, selectedUrl} = parsedBody.data;
    const summary = sanitizeMaterialSummary(text);
    const extracted = extractCandidateUrls(text);
    const candidateStrings = selectedUrl ? [selectedUrl] : extracted;

    if (candidateStrings.length === 0) {
      await recordConversion({
        requestId,
        platform: 'unknown',
        source: 'provider_api',
        materialSummary: summary,
        status: 'failed',
        errorCode: 'INVALID_MATERIAL',
        latencyMs: Date.now() - startedAt,
      });
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'INVALID_MATERIAL',
        message: '未在输入文本中识别到有效的 HTTP(S) 商品链接。',
        nextStep: '请从购物 App 中点击「分享 → 复制链接」，再粘贴到此处。',
      };
      return c.json(body, 422);
    }

    for (const urlStr of candidateStrings) {
      try {
        const u = new URL(urlStr);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || isForbiddenHostname(u.hostname)) {
          await recordSecurityEvent('SSRF_BLOCKED', `Blocked host: ${u.hostname}`, ip);
          await recordConversion({
            requestId,
            platform: 'unknown',
            source: 'provider_api',
            materialSummary: summary,
            status: 'failed',
            errorCode: 'SSRF_BLOCKED',
            latencyMs: Date.now() - startedAt,
          });
          const body: ConvertErrorResponse = {
            ok: false,
            requestId,
            code: 'SSRF_BLOCKED',
            message: '检测到本机、内网或 IP 字面量地址，已出于安全策略拦截。',
            nextStep: '仅支持公开的合规电商平台域名链接。',
          };
          return c.json(body, 400);
        }
      } catch {
        const body: ConvertErrorResponse = {
          ok: false,
          requestId,
          code: 'INVALID_MATERIAL',
          message: '提取到的链接格式无法解析。',
          nextStep: '请核对完整商品链接后重试。',
        };
        return c.json(body, 422);
      }
    }

    const annotated: CandidateLink[] = candidateStrings.map((url) => {
      const parsed = new URL(url);
      const matched = registry.detectForUrl(url);
      return {
        url,
        domain: parsed.hostname,
        detectedPlatform: matched?.id ?? null,
        platformName: matched?.name ?? null,
      };
    });

    let targetUrl: string;
    if (annotated.length === 1) {
      targetUrl = annotated[0].url;
    } else {
      const supportedCandidates = annotated.filter((cnd) => cnd.detectedPlatform !== null);
      if (supportedCandidates.length === 1) {
        targetUrl = supportedCandidates[0].url;
      } else {
        await recordConversion({
          requestId,
          platform: supportedCandidates[0]?.detectedPlatform ?? 'unknown',
          source: 'provider_api',
          materialSummary: summary,
          status: 'ambiguous',
          errorCode: 'AMBIGUOUS_INPUT',
          latencyMs: Date.now() - startedAt,
        });
        const body: ConvertErrorResponse = {
          ok: false,
          requestId,
          code: 'AMBIGUOUS_INPUT',
          message: `检测到 ${annotated.length} 个候选链接，请明确选择需要转链的商品链接。`,
          nextStep: '点击下方任意一条候选链接即可单独发起转链，系统不会静默猜测。',
          candidates: annotated,
        };
        return c.json(body, 409);
      }
    }

    const provider = registry.detectForUrl(targetUrl);
    if (!provider) {
      await recordConversion({
        requestId,
        platform: 'unknown',
        source: 'provider_api',
        materialSummary: summary,
        originalUrl: targetUrl,
        status: 'failed',
        errorCode: 'UNSUPPORTED_PLATFORM',
        latencyMs: Date.now() - startedAt,
      });
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'UNSUPPORTED_PLATFORM',
        message: `暂不支持域名 ${new URL(targetUrl).hostname} 的自动转链。`,
        nextStep: '您仍可直接打开下方原链接购物（非推广链接）；当前支持京东联盟及沙箱验证平台。',
        platform: null,
        fallbackUrl: targetUrl,
        fallbackNotice: '非推广链接：直接使用原地址访问，不产生联盟归因。',
      };
      return c.json(body, 422);
    }

    try {
      const result = await provider.convert(targetUrl, text);
      const latencyMs = Date.now() - startedAt;

      if (result.ok === false) {
        await recordConversion({
          requestId,
          platform: provider.id,
          source: provider.dataOrigin,
          materialSummary: summary,
          originalUrl: targetUrl,
          status: 'failed',
          errorCode: result.code,
          latencyMs,
        });
        const statusMap: Record<string, 400 | 422 | 502 | 503> = {
          PROVIDER_NOT_CONFIGURED: 503,
          PROVIDER_PERMISSION_DENIED: 502,
          UPSTREAM_FAILURE: 502,
          NOT_PROMOTABLE: 422,
          SSRF_BLOCKED: 400,
        };
        const body: ConvertErrorResponse = {
          ok: false,
          requestId,
          code: result.code,
          message: result.message,
          nextStep: result.nextStep,
          platform: provider.id,
          fallbackUrl: targetUrl,
          fallbackNotice: '非推广链接：可直接访问原商品，但不计入联盟返佣。',
        };
        return c.json(body, statusMap[result.code] ?? 422);
      }

      const conversionId = await recordConversion({
        requestId,
        platform: provider.id,
        source: result.source,
        materialSummary: result.materialTitle || summary,
        materialId: result.materialId,
        originalUrl: targetUrl,
        promotionUrl: result.promotionUrl,
        deepLink: result.deepLink,
        status: 'converted',
        estimatedCommissionMinor: result.estimatedCommission?.amountMinor ?? null,
        currency: result.currency,
        latencyMs,
      });

      const body: ConvertSuccessResponse = {
        ok: true,
        requestId,
        conversionId,
        status: 'converted',
        platform: provider.id,
        platformName: provider.name,
        promotionUrl: result.promotionUrl,
        deepLink: result.deepLink,
        originalUrl: targetUrl,
        materialTitle: result.materialTitle,
        materialId: result.materialId,
        estimatedCommission: result.estimatedCommission,
        currency: result.currency,
        source: result.source,
        convertedAt: new Date().toISOString(),
        notice: result.notice,
      };
      return c.json(body, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知上游错误';
      const isSsrf = msg.startsWith('SSRF_BLOCKED');
      const code = isSsrf ? 'SSRF_BLOCKED' : 'UPSTREAM_FAILURE';
      if (isSsrf) {
        await recordSecurityEvent('SSRF_REDIRECT_BLOCKED', msg, ip);
      }
      await recordConversion({
        requestId,
        platform: provider.id,
        source: provider.dataOrigin,
        materialSummary: summary,
        originalUrl: targetUrl,
        status: 'failed',
        errorCode: code,
        latencyMs: Date.now() - startedAt,
      });
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code,
        message: isSsrf
          ? '短链重定向目标触发了安全白名单或内网 IP 拦截。'
          : '联盟上游服务暂时不可用或响应超时。',
        nextStep: isSsrf
          ? '请粘贴标准商品页链接重试。'
          : '请稍后重试，或点击下方非推广原链接直接购物。',
        platform: provider.id,
        fallbackUrl: isSsrf ? null : targetUrl,
        fallbackNotice: isSsrf ? null : '非推广链接：可直接访问原商品，不计入返佣。',
      };
      return c.json(body, isSsrf ? 400 : 502);
    }
  });

  const adminApi = new Hono<AppEnv>();

  adminApi.get('/auth/status', async (c) => {
    const mode = getAuthMode(c.env);
    const authenticated = await isAdminAuthenticated(c);
    return c.json({
      ok: true,
      authenticated,
      authMode: mode.authMode,
      needsSetup: false,
      accessConfigured: mode.accessConfigured,
      repoUrl: REPO_URL,
    });
  });

  adminApi.use('*', async (c, next) => {
    if (c.req.path.endsWith('/auth/status')) {
      return next();
    }
    return requireAdminAuth(c, next);
  });

  adminApi.get('/ledger/summary', async (c) => {
    const origin = parseOrigin(c.req.query('origin'));
    const platform = parsePlatform(c.req.query('platform'));
    const from = c.req.query('from') || undefined;
    const to = c.req.query('to') || undefined;
    const totals = await getLedgerSummary({origin, platform, from, to});
    return c.json({ok: true, origin, totals});
  });

  adminApi.get('/orders', async (c) => {
    const origin = parseOrigin(c.req.query('origin'));
    const platform = parsePlatform(c.req.query('platform'));
    const status = parseOrderStatus(c.req.query('status'));
    const limit = Number(c.req.query('limit') || 100);
    const orders = await listOrders({origin, platform, status, limit});
    return c.json({ok: true, origin, orders});
  });

  adminApi.get('/orders/:id/adjustments', async (c) => {
    const orderId = Number(c.req.param('id'));
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return c.json({ok: false, message: '无效订单编号'}, 400);
    }
    const rows = await getDb()
      .prepare(
        `SELECT id, previous_status, new_status, previous_estimated_minor, new_estimated_minor,
                previous_settled_minor, new_settled_minor, reason, created_at
         FROM order_adjustments WHERE order_id = ? ORDER BY id DESC`
      )
      .bind(orderId)
      .all();
    return c.json({ok: true, adjustments: rows.results});
  });

  adminApi.get('/conversions', async (c) => {
    const platform = parsePlatform(c.req.query('platform'));
    const statusRaw = c.req.query('status');
    const status =
      statusRaw === 'converted' || statusRaw === 'failed' || statusRaw === 'ambiguous'
        ? statusRaw
        : 'all';
    const limit = Number(c.req.query('limit') || 100);
    const conversions = await listConversions({platform, status, limit});
    return c.json({ok: true, conversions});
  });

  adminApi.get('/providers', async (c) => {
    const registry = new ProviderRegistry(c.env);
    return c.json({ok: true, providers: await registry.getAdminStatus()});
  });

  adminApi.post('/providers/:id/probe', async (c) => {
    const id = c.req.param('id') as PlatformId;
    const registry = new ProviderRegistry(c.env);
    const provider = registry.getById(id);
    if (!provider) {
      return c.json({ok: false, message: '未找到指定平台适配器。'}, 404);
    }
    const probeResult = await provider.probe();
    const checkedAt = probeResult.checkedAt;
    await getDb()
      .prepare(
        `UPDATE providers SET last_probe_at = ?, last_probe_status = ?, updated_at = ? WHERE id = ?`
      )
      .bind(checkedAt, probeResult.verificationState, checkedAt, provider.id)
      .run();
    return c.json({ok: true, probe: probeResult});
  });

  const SyncBodySchema = z.object({
    providerId: z.enum(['jd', 'sandbox', 'taobao', 'pdd']),
    windowHours: z.number().min(1).max(168).optional(),
  });

  adminApi.post('/sync', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ok: false, message: '无效 JSON'}, 400);
    }
    const parsed = SyncBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ok: false, message: '请选择有效的同步平台。'}, 400);
    }
    const result = await runManualProviderSync(
      c.env,
      parsed.data.providerId,
      parsed.data.windowHours ?? 24
    );
    return c.json({
      ok: result.ok,
      syncOutcome: result.syncOutcome,
      sync: result.sync,
      message: result.message,
      manualCoverage: result.manualCoverage,
      continuationHint: result.continuationHint,
    });
  });

  adminApi.get('/sync/history', async (c) => {
    const limit = Number(c.req.query('limit') || 25);
    const history = await listSyncHistory(limit);
    return c.json({ok: true, history});
  });

  adminApi.get('/security-events', async (c) => {
    const rows = await getDb()
      .prepare(
        `SELECT id, event_type, detail, ip_hash, created_at
         FROM security_events ORDER BY id DESC LIMIT 40`
      )
      .all<Record<string, unknown>>();

    const events: SecurityEventDTO[] = rows.results.map((r) => ({
      id: Number(r.id),
      eventType: String(r.event_type),
      detail: String(r.detail),
      ipHash: String(r.ip_hash),
      createdAt: String(r.created_at),
    }));
    return c.json({ok: true, events});
  });

  adminApi.get('/export', async (c) => {
    const format = c.req.query('format') === 'json' ? 'json' : 'csv';
    const origin = parseOrigin(c.req.query('origin'));
    const platform = parsePlatform(c.req.query('platform'));
    const status = parseOrderStatus(c.req.query('status'));
    const orders = await listOrders({origin, platform, status, limit: 500});
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'json') {
      return c.json(
        {
          exportedAt: new Date().toISOString(),
          dataOrigin: origin,
          note: '不含任何平台密钥或敏感凭据',
          orders,
        },
        200,
        {
          'Content-Disposition': `attachment; filename="cashyback-orders-${origin}-${stamp}.json"`,
        }
      );
    }

    const csv = exportOrdersAsCsv(orders);
    return c.body(`\uFEFF${csv}`, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="cashyback-orders-${origin}-${stamp}.csv"`,
    });
  });

  app.route('/api/v1/admin', adminApi);
  app.route('/api/v1', publicApi);

  app.all('/api/*', (c) => {
    return c.json({ok: false, code: 'NOT_FOUND', message: 'API 端点不存在。'}, 404);
  });

  app.all('*', async (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ok: false, code: 'NOT_FOUND', message: 'API 端点不存在。'}, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });

  return app;
}