import crypto from 'crypto';
import express from 'express';
import type {
  CandidateLink,
  ConvertErrorResponse,
  ConvertSuccessResponse,
} from '../../src/shared/contracts.ts';
import {ConvertRequestSchema} from '../../src/shared/contracts.ts';
import {recordConversion} from '../ledger/ledgerService.ts';
import {
  detectProviderForUrl,
  getPublicProvidersInfo,
} from '../providers/registry.ts';
import {
  checkConvertRateAndQuota,
  detectForbiddenAttributionKeys,
  extractCandidateUrls,
  isForbiddenHostname,
  recordSecurityEvent,
  sanitizeMaterialSummary,
} from '../security/guards.ts';

export const publicRouter = express.Router();

publicRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

publicRouter.get('/providers', (_req, res) => {
  res.json({
    ok: true,
    providers: getPublicProvidersInfo(),
    repoUrl: 'https://github.com/Skyline-Gazer/CashBack-Bot',
  });
});

publicRouter.post(
  '/convert',
  express.json({limit: '4kb'}),
  async (req, res) => {
    const startedAt = Date.now();
    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

    // 1. Rate limit & daily quota safeguard
    const quota = checkConvertRateAndQuota(clientIp);
    if (!quota.allowed) {
      recordSecurityEvent('RATE_LIMITED', quota.reason || 'Rate limit exceeded', clientIp);
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'RATE_LIMITED',
        message: quota.reason || '请求过于频繁，请稍后再试。',
        nextStep: '请等待 1 分钟后重试，或直接使用原商品链接访问。',
      };
      res.status(429).json(body);
      return;
    }

    // 2. Reject any attempt to inject or override server-side affiliate attribution
    const forbiddenKeys = detectForbiddenAttributionKeys(req.body);
    if (forbiddenKeys.length > 0) {
      recordSecurityEvent(
        'ATTRIBUTION_OVERRIDE_BLOCKED',
        `Rejected caller keys: ${forbiddenKeys.join(', ')}`,
        clientIp
      );
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'INVALID_REQUEST',
        message: '公开转链接口不支持自定义联盟身份、推广位或密钥参数。',
        nextStep: '请仅提交 {"text": "分享文案或商品链接"}，归因身份由服务端统一托管。',
      };
      res.status(400).json(body);
      return;
    }

    // 3. Strict schema validation
    const parsedBody = ConvertRequestSchema.safeParse(req.body);
    if (!parsedBody.success) {
      const firstIssue = parsedBody.error.issues[0]?.message || '请求格式无效';
      const body: ConvertErrorResponse = {
        ok: false,
        requestId,
        code: 'INVALID_REQUEST',
        message: firstIssue,
        nextStep: '请粘贴包含商品链接的文本后重试。',
      };
      res.status(400).json(body);
      return;
    }

    const {text, selectedUrl} = parsedBody.data;
    const summary = sanitizeMaterialSummary(text);
    const extracted = extractCandidateUrls(text);

    // If selectedUrl is explicitly supplied, verify it is safe and present (or standalone)
    const candidateStrings = selectedUrl ? [selectedUrl] : extracted;

    if (candidateStrings.length === 0) {
      recordConversion({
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
      res.status(422).json(body);
      return;
    }

    // 4. SSRF & private host screening before any provider routing
    for (const urlStr of candidateStrings) {
      try {
        const u = new URL(urlStr);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || isForbiddenHostname(u.hostname)) {
          recordSecurityEvent('SSRF_BLOCKED', `Blocked host: ${u.hostname}`, clientIp);
          recordConversion({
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
          res.status(400).json(body);
          return;
        }
      } catch {
        const body: ConvertErrorResponse = {
          ok: false,
          requestId,
          code: 'INVALID_MATERIAL',
          message: '提取到的链接格式无法解析。',
          nextStep: '请核对完整商品链接后重试。',
        };
        res.status(422).json(body);
        return;
      }
    }

    // 5. Deterministic multi-URL handling (FR-01)
    const annotated: CandidateLink[] = candidateStrings.map((url) => {
      const parsed = new URL(url);
      const matched = detectProviderForUrl(url);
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
      const supportedCandidates = annotated.filter((c) => c.detectedPlatform !== null);
      if (supportedCandidates.length === 1) {
        // Deterministic unique valid candidate wins
        targetUrl = supportedCandidates[0].url;
      } else {
        recordConversion({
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
        res.status(409).json(body);
        return;
      }
    }

    // 6. Match provider
    const provider = detectProviderForUrl(targetUrl);
    if (!provider) {
      recordConversion({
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
      res.status(422).json(body);
      return;
    }

    // 7. Execute provider conversion
    try {
      const result = await provider.convert(targetUrl, text);
      const latencyMs = Date.now() - startedAt;

      if (!result.ok) {
        recordConversion({
          requestId,
          platform: provider.id,
          source: provider.dataOrigin,
          materialSummary: summary,
          originalUrl: targetUrl,
          status: 'failed',
          errorCode: result.code,
          latencyMs,
        });
        const statusMap: Record<string, number> = {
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
        res.status(statusMap[result.code] ?? 422).json(body);
        return;
      }

      const conversionId = recordConversion({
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
      res.status(200).json(body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知上游错误';
      const isSsrf = msg.startsWith('SSRF_BLOCKED');
      const code = isSsrf ? 'SSRF_BLOCKED' : 'UPSTREAM_FAILURE';
      if (isSsrf) {
        recordSecurityEvent('SSRF_REDIRECT_BLOCKED', msg, clientIp);
      }
      recordConversion({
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
      res.status(isSsrf ? 400 : 502).json(body);
    }
  }
);
