import crypto from 'crypto';
import type {
  OrderNormalizedStatus,
  ProviderCapabilities,
  ProviderVerificationState,
} from '../../src/shared/contracts.ts';
import {isDomainInAllowlist, resolveAllowlistedShortUrl} from '../security/guards.ts';
import type {
  AffiliateProvider,
  NormalizedSyncedOrder,
  ProviderConvertResult,
  ProviderCredentialSummary,
  ProviderOrderSyncResult,
  ProviderProbeResult,
} from './types.ts';

const JD_GATEWAY = 'https://api.jd.com/routerjson';

const JD_DOMAINS = [
  'item.jd.com',
  'item.m.jd.com',
  'npcitem.jd.hk',
  'u.jd.com',
  '3.cn',
  'pro.jd.com',
  'pro.m.jd.com',
  're.jd.com',
];

const JD_SHORT_DOMAINS = ['u.jd.com', '3.cn'];

function formatShanghaiTimestamp(date: Date): string {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return formatter.format(date).replace('T', ' ');
}

/**
 * Official JD Union Open Platform MD5 signature builder.
 * Sorts system parameters lexicographically, concatenates secret + k1v1... + secret, and MD5 uppercases.
 */
export function buildJdSignature(
  params: Record<string, string>,
  appSecret: string
): string {
  const sortedKeys = Object.keys(params).sort();
  let canonical = appSecret;
  for (const key of sortedKeys) {
    if (key === 'sign' || params[key] === undefined || params[key] === '') {
      continue;
    }
    canonical += `${key}${params[key]}`;
  }
  canonical += appSecret;
  return crypto.createHash('md5').update(canonical, 'utf8').digest('hex').toUpperCase();
}

function getJdEnvCredentials() {
  const appKey = process.env.JD_APP_KEY?.trim() || '';
  const appSecret = process.env.JD_APP_SECRET?.trim() || '';
  const siteId = process.env.JD_SITE_ID?.trim() || '';
  const positionId = process.env.JD_POSITION_ID?.trim() || '';
  const unionId = process.env.JD_UNION_ID?.trim() || '';
  return {appKey, appSecret, siteId, positionId, unionId};
}

function extractJdSku(urlStr: string): string | null {
  const match = urlStr.match(/\/(\d{5,16})\.html/i) || urlStr.match(/[?&]sku=(\d{5,16})/i);
  return match ? match[1] : null;
}

function mapJdValidCode(validCode: number): OrderNormalizedStatus {
  // Official JD Union validCode mapping:
  // 15: 待付款, 16: 已付款, 17: 已完成(可结算), 18/24: 已结算
  // 2/3/4/5/6/7/8/9/10/11/12/13/14: 拆单/取消/无效
  if (validCode === 17 || validCode === 18 || validCode === 24) return 'settled';
  if (validCode === 16) return 'estimated';
  if (validCode === 15) return 'pending';
  return 'invalidated';
}

function toMinorCents(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export class JdUnionProvider implements AffiliateProvider {
  readonly id = 'jd' as const;
  readonly name = '京东联盟';
  readonly tier = 'P0' as const;
  readonly enabled = true;
  readonly dataOrigin = 'provider_api' as const;
  readonly supportedDomains = JD_DOMAINS;
  readonly note =
    'P0 真实联盟适配器（jd.union.open.promotion.common.get / order.row.query）；未配置密钥时明确返回受阻状态，绝不伪造推广链接。';

  readonly capabilities: ProviderCapabilities = {
    detect: true,
    resolve: true,
    convert: true,
    orderSync: true,
    commissionEstimate: false,
    deepLink: true,
  };

  isConfigured(): boolean {
    const creds = getJdEnvCredentials();
    return Boolean(creds.appKey && creds.appSecret && creds.siteId);
  }

  getVerificationState(): ProviderVerificationState {
    return this.isConfigured() ? 'verified' : 'not_configured';
  }

  getCredentialSummary(): ProviderCredentialSummary {
    const creds = getJdEnvCredentials();
    const maskedSite = creds.siteId ? `Site ***${creds.siteId.slice(-4)}` : '未配置 SiteID';
    const maskedPos = creds.positionId ? ` / Pos ***${creds.positionId.slice(-4)}` : '';
    return {
      hasAppKey: Boolean(creds.appKey),
      hasAppSecret: Boolean(creds.appSecret),
      hasSiteOrPositionId: Boolean(creds.siteId),
      attributionLabel: `${maskedSite}${maskedPos}`,
    };
  }

  detect(url: URL): boolean {
    return isDomainInAllowlist(url.hostname, this.supportedDomains);
  }

  private async callJdApi(
    method: string,
    paramJson: Record<string, unknown>
  ): Promise<{ok: true; payload: Record<string, unknown>} | {ok: false; code: 'PROVIDER_PERMISSION_DENIED' | 'UPSTREAM_FAILURE'; message: string}> {
    const creds = getJdEnvCredentials();
    const timestamp = formatShanghaiTimestamp(new Date());
    const sysParams: Record<string, string> = {
      method,
      app_key: creds.appKey,
      timestamp,
      format: 'json',
      v: '1.0',
      sign_method: 'md5',
      '360buy_param_json': JSON.stringify(paramJson),
    };
    sysParams.sign = buildJdSignature(sysParams, creds.appSecret);

    const formBody = new URLSearchParams(sysParams);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const resp = await fetch(JD_GATEWAY, {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'},
        body: formBody.toString(),
        signal: controller.signal,
      });

      if (!resp.ok) {
        return {
          ok: false,
          code: 'UPSTREAM_FAILURE',
          message: `京东联盟网关返回 HTTP ${resp.status}`,
        };
      }

      const json = (await resp.json()) as Record<string, unknown>;
      if (json.error_response && typeof json.error_response === 'object') {
        const errObj = json.error_response as {code?: string; zh_desc?: string; en_desc?: string};
        const msg = errObj.zh_desc || errObj.en_desc || '京东联盟接口鉴权或权限失败';
        const isPerm =
          String(errObj.code || '').includes('permission') ||
          msg.includes('权限') ||
          msg.includes('签名') ||
          msg.includes('app_key');
        return {
          ok: false,
          code: isPerm ? 'PROVIDER_PERMISSION_DENIED' : 'UPSTREAM_FAILURE',
          message: `${msg} (code: ${errObj.code ?? 'unknown'})`,
        };
      }

      return {ok: true, payload: json};
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        code: 'UPSTREAM_FAILURE',
        message: isAbort ? '请求京东联盟网关超时（8s）' : '连接京东联盟网关失败',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async convert(materialUrl: string): Promise<ProviderConvertResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        code: 'PROVIDER_NOT_CONFIGURED',
        message: '京东联盟真实 API 凭证尚未配置（缺少 JD_APP_KEY / JD_APP_SECRET / JD_SITE_ID）。',
        nextStep:
          '请在服务端 Secrets / 环境变量中配置真实京东联盟凭证，或使用下方原链接直接购买（非推广链接），亦可用沙箱测试链接验证全流程。',
      };
    }

    let resolvedUrl = materialUrl;
    const parsed = new URL(materialUrl);
    if (isDomainInAllowlist(parsed.hostname, JD_SHORT_DOMAINS)) {
      const safe = await resolveAllowlistedShortUrl(materialUrl, JD_DOMAINS, 3);
      resolvedUrl = safe.finalUrl;
    }

    const creds = getJdEnvCredentials();
    const promotionCodeReq: Record<string, unknown> = {
      materialId: resolvedUrl,
      siteId: creds.siteId,
    };
    if (creds.positionId && /^\d+$/.test(creds.positionId)) {
      promotionCodeReq.positionId = Number(creds.positionId);
    }

    const apiRes = await this.callJdApi('jd.union.open.promotion.common.get', {
      promotionCodeReq,
    });

    if (!apiRes.ok) {
      return {
        ok: false,
        code: apiRes.code,
        message: apiRes.message,
        nextStep:
          apiRes.code === 'PROVIDER_PERMISSION_DENIED'
            ? '请前往京东联盟开放平台核查 AppKey/Secret 与 promotion.common.get 接口权限。'
            : '请稍后重试，或先通过下方原链接访问商品（非推广链接）。',
      };
    }

    const wrapper = apiRes.payload.jd_union_open_promotion_common_get_responce as
      | {getResult?: string}
      | undefined;
    if (!wrapper?.getResult) {
      return {
        ok: false,
        code: 'UPSTREAM_FAILURE',
        message: '京东联盟返回了无法解析的响应结构。',
        nextStep: '请检查接口版本或稍后重试。',
      };
    }

    let parsedResult: {code?: number; message?: string; data?: {clickURL?: string; jCommand?: string}};
    try {
      parsedResult = JSON.parse(wrapper.getResult);
    } catch {
      return {
        ok: false,
        code: 'UPSTREAM_FAILURE',
        message: '京东联盟响应 JSON 解析失败。',
        nextStep: '请稍后重试。',
      };
    }

    if (parsedResult.code !== 200 || !parsedResult.data?.clickURL) {
      const msg = parsedResult.message || '该商品当前不支持联盟推广转链';
      const notPromotable =
        parsedResult.code === 2001901 ||
        msg.includes('非联盟') ||
        msg.includes('不支持') ||
        msg.includes('无推广');
      return {
        ok: false,
        code: notPromotable ? 'NOT_PROMOTABLE' : 'UPSTREAM_FAILURE',
        message: `${msg} (code: ${parsedResult.code ?? 'unknown'})`,
        nextStep: '该物料可能未加入京东联盟推广计划，可直接使用原链接购买（无返佣）。',
      };
    }

    const skuId = extractJdSku(resolvedUrl);
    return {
      ok: true,
      promotionUrl: parsedResult.data.clickURL,
      deepLink: skuId ? `openapp.jdmobile://virtual?params=${encodeURIComponent(JSON.stringify({category: 'jump', des: 'm', url: parsedResult.data.clickURL}))}` : null,
      materialTitle: skuId ? `京东商品 #${skuId}` : '京东推广商品',
      materialId: skuId,
      estimatedCommission: null, // promotion.common.get does not guarantee commission rate; never fabricate 0
      currency: 'CNY',
      source: 'provider_api',
      notice:
        '已由京东联盟官方接口生成推广链接。实际是否可追踪及计佣以京东联盟自购规则、优惠券叠加与最终结算为准。',
    };
  }

  async syncOrders(windowStart: string, windowEnd: string): Promise<ProviderOrderSyncResult> {
    if (!this.isConfigured()) {
      return {
        status: 'blocked',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage:
          'BLOCKED: 未配置京东联盟真实凭证（JD_APP_KEY / JD_APP_SECRET / JD_SITE_ID），无法调用 jd.union.open.order.row.query。',
      };
    }

    const startStr = formatShanghaiTimestamp(new Date(windowStart));
    const endStr = formatShanghaiTimestamp(new Date(windowEnd));

    const apiRes = await this.callJdApi('jd.union.open.order.row.query', {
      orderReq: {
        pageIndex: 1,
        pageSize: 50,
        type: 3, // Update time dimension for idempotent incremental sync
        startTime: startStr,
        endTime: endStr,
      },
    });

    if (!apiRes.ok) {
      return {
        status: 'failed',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage: apiRes.message,
      };
    }

    const wrapper = apiRes.payload.jd_union_open_order_row_query_responce as
      | {queryResult?: string}
      | undefined;

    if (!wrapper?.queryResult) {
      return {
        status: 'failed',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage: '京东订单行接口返回结构异常。',
      };
    }

    let parsedResult: {
      code?: number;
      message?: string;
      data?: Array<Record<string, unknown>>;
    };
    try {
      parsedResult = JSON.parse(wrapper.queryResult);
    } catch {
      return {
        status: 'failed',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage: '京东订单响应 JSON 解析失败。',
      };
    }

    if (parsedResult.code !== 200) {
      return {
        status: 'failed',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage: `${parsedResult.message || '订单查询失败'} (code: ${parsedResult.code})`,
      };
    }

    const rawList = Array.isArray(parsedResult.data) ? parsedResult.data : [];
    const orders: NormalizedSyncedOrder[] = rawList.map((row) => {
      const validCode = Number(row.validCode ?? 0);
      const normalizedStatus = mapJdValidCode(validCode);
      const lineId = String(row.id || `${row.orderId}_${row.skuId}`);
      const estMinor = toMinorCents(row.estimateFee);
      const actualMinor = toMinorCents(row.actualFee);

      return {
        providerOrderId: String(row.orderId ?? lineId),
        providerOrderLineId: lineId,
        source: 'provider_api',
        itemTitle: String(row.skuName || `京东商品 #${row.skuId ?? ''}`).slice(0, 140),
        skuId: row.skuId ? String(row.skuId) : null,
        rawStatus: `jd_validCode_${validCode}`,
        normalizedStatus,
        paidAmountMinor: toMinorCents(row.estimateCosPrice ?? row.price),
        estimatedCommissionMinor: normalizedStatus === 'invalidated' ? 0 : estMinor,
        settledCommissionMinor: normalizedStatus === 'settled' ? actualMinor || estMinor : 0,
        currency: 'CNY',
        scale: 100,
        orderedAt: typeof row.orderTime === 'string' ? row.orderTime : new Date().toISOString(),
        settledAt: typeof row.finishTime === 'string' && row.finishTime ? row.finishTime : null,
        rawSummary: {
          validCode,
          commissionRate: row.commissionRate ?? null,
          subSideRate: row.subSideRate ?? null,
          plus: row.plus ?? null,
        },
      };
    });

    return {
      status: 'success',
      source: 'provider_api',
      watermark: windowEnd,
      orders,
    };
  }

  async probe(): Promise<ProviderProbeResult> {
    const checkedAt = new Date().toISOString();
    if (!this.isConfigured()) {
      return {
        ok: false,
        verificationState: 'not_configured',
        message: 'BLOCKED: 尚未配置 JD_APP_KEY / JD_APP_SECRET / JD_SITE_ID 环境变量。',
        checkedAt,
      };
    }

    // Read-only minimal time window check (last 10 minutes) without creating transactions
    const end = new Date();
    const start = new Date(end.getTime() - 10 * 60_000);
    const res = await this.syncOrders(start.toISOString(), end.toISOString());
    if (res.status === 'success') {
      return {
        ok: true,
        verificationState: 'verified',
        message: `PASS: 京东联盟 API 签名与连通性验证通过（近 10 分钟返回 ${res.orders.length} 条订单行）。`,
        checkedAt,
      };
    }
    return {
      ok: false,
      verificationState: 'error',
      message: res.errorMessage || '京东联盟连通性探测失败。',
      checkedAt,
    };
  }
}
