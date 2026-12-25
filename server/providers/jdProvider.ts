import {createHash} from 'node:crypto';
import type {
  OrderNormalizedStatus,
  ProviderCapabilities,
  ProviderVerificationState,
} from '../../src/shared/contracts.ts';
import {
  getPromotionMode,
  getSceneId,
  isJdConfigured,
  parseJdConfig,
  type JdConfig,
} from '../config/jdConfig.ts';
import {
  extractPromotionWrapper,
  innerResultToConvertFailure,
  isJdRetailProductPageUrl,
  JD_METHOD_BYSUBUNIONID,
  JD_METHOD_COMMON,
  parseJdPromotionInner,
  pickClickUrl,
  type JdPromotionApiFailure,
} from './jdPromotion.ts';
import type {Env} from '../env.ts';
import {JD_PAGE_SIZE} from '../sync/jdSyncConstants.ts';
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
const PAGE_SIZE = JD_PAGE_SIZE;

export type JdOrderPageFetchResult =
  | {ok: true; orders: NormalizedSyncedOrder[]; hasMore: boolean}
  | {ok: false; message: string};

export type JdOrderPageFetcher = (
  startStr: string,
  endStr: string,
  pageIndex: number
) => Promise<JdOrderPageFetchResult>;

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

/** JD Open Platform MD5 sign — compatible with Workers nodejs_compat */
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
  return createHash('md5').update(canonical, 'utf8').digest('hex').toUpperCase();
}

function getJdConfig(env: Env): JdConfig | null {
  return parseJdConfig(env.JD_CONFIG);
}

function extractJdSku(urlStr: string): string | null {
  const match = urlStr.match(/\/(\d{5,16})\.html/i) || urlStr.match(/[?&]sku=(\d{5,16})/i);
  return match ? match[1] : null;
}

function mapJdValidCode(validCode: number): OrderNormalizedStatus {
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

function mapRawOrderRow(row: Record<string, unknown>): NormalizedSyncedOrder {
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
}

export class JdUnionProvider implements AffiliateProvider {
  readonly id = 'jd' as const;
  readonly name = '京东联盟';
  readonly tier = 'P0' as const;
  readonly enabled = true;
  readonly dataOrigin = 'provider_api' as const;
  readonly supportedDomains = JD_DOMAINS;
  readonly note =
    'P0 真实联盟适配器（默认 bysubunionid.get 导购转链；可选 common.get；订单 order.row.query）。';

  readonly capabilities: ProviderCapabilities = {
    detect: true,
    resolve: true,
    convert: true,
    orderSync: true,
    commissionEstimate: false,
    deepLink: true,
  };

  /** Test-only: inject mock pagination without network */
  private testPageFetcher: JdOrderPageFetcher | null = null;

  constructor(private readonly env: Env) {}

  setOrderPageFetcherForTests(fetcher: JdOrderPageFetcher | null): void {
    this.testPageFetcher = fetcher;
  }

  isConfigured(): boolean {
    return isJdConfigured(getJdConfig(this.env));
  }

  getVerificationState(): ProviderVerificationState {
    return this.isConfigured() ? 'verified' : 'not_configured';
  }

  getCredentialSummary(): ProviderCredentialSummary {
    const creds = getJdConfig(this.env);
    const mode = creds ? getPromotionMode(creds) : 'social';
    const maskedSite = creds?.siteId ? `Site ***${creds.siteId.slice(-4)}` : '—';
    return {
      hasAppKey: Boolean(creds?.appKey),
      hasAppSecret: Boolean(creds?.appSecret),
      hasSiteOrPositionId: mode === 'common' ? Boolean(creds?.siteId) : Boolean(creds?.positionId),
      attributionLabel:
        mode === 'social'
          ? `social / sceneId ${creds ? getSceneId(creds) : 2}`
          : `common / ${maskedSite}`,
    };
  }

  detect(url: URL): boolean {
    return isDomainInAllowlist(url.hostname, this.supportedDomains);
  }

  private async callJdApi(
    method: string,
    paramJson: Record<string, unknown>
  ): Promise<
    | {ok: true; payload: Record<string, unknown>}
    | {ok: false; code: 'PROVIDER_PERMISSION_DENIED' | 'UPSTREAM_FAILURE'; message: string}
  > {
    const creds = getJdConfig(this.env);
    if (!creds) {
      return {ok: false, code: 'UPSTREAM_FAILURE', message: 'JD_CONFIG 未配置'};
    }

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

  private failureFromPromotionApi(f: JdPromotionApiFailure): ProviderConvertResult {
    return {
      ok: false,
      code: f.code,
      message: f.message,
      nextStep: f.nextStep,
    };
  }

  private async invokePromotionMethod(
    method: string,
    promotionCodeReq: Record<string, unknown>
  ): Promise<
    | {ok: true; clickURL: string}
    | {ok: false; failure: JdPromotionApiFailure}
  > {
    const apiRes = await this.callJdApi(method, {promotionCodeReq});
    if (apiRes.ok === false) {
      return {
        ok: false,
        failure: {
          ok: false,
          code: apiRes.code,
          message: apiRes.message,
          nextStep:
            apiRes.code === 'PROVIDER_PERMISSION_DENIED'
              ? `接口：${method}。请向京东联盟申请对应 API 权限（导购媒体常用 ${JD_METHOD_BYSUBUNIONID}）。`
              : '请稍后重试，或先通过原商品链接访问（非推广链接）。',
        },
      };
    }

    const getResult = extractPromotionWrapper(apiRes.payload, method);
    if (!getResult) {
      return {
        ok: false,
        failure: {
          ok: false,
          code: 'UPSTREAM_FAILURE',
          message: '京东联盟返回了无法解析的响应结构。',
          nextStep: '请检查接口版本或稍后重试。',
        },
      };
    }

    const parsedResult = parseJdPromotionInner(getResult);
    if (!parsedResult) {
      return {
        ok: false,
        failure: {
          ok: false,
          code: 'UPSTREAM_FAILURE',
          message: '京东联盟响应 JSON 解析失败。',
          nextStep: '请稍后重试。',
        },
      };
    }

    if (parsedResult.code !== 200) {
      return {ok: false, failure: innerResultToConvertFailure(method, parsedResult)};
    }

    const clickURL = pickClickUrl(parsedResult.data);
    if (!clickURL) {
      return {
        ok: false,
        failure: {
          ok: false,
          code: 'UPSTREAM_FAILURE',
          message: '京东联盟未返回 clickURL 长链接。',
          nextStep: '请稍后重试或联系联盟核查媒体转链权限。',
        },
      };
    }

    return {ok: true, clickURL};
  }

  private async convertViaBysubunionid(
    creds: JdConfig,
    resolvedUrl: string
  ): Promise<ProviderConvertResult | null> {
    const primaryScene = getSceneId(creds);
    const scenes: Array<1 | 2> =
      primaryScene === 2 ? [2, 1] : [primaryScene];

    let lastFailure: JdPromotionApiFailure | null = null;

    for (const sceneId of scenes) {
      if (sceneId === 1 && isJdRetailProductPageUrl(resolvedUrl)) {
        continue;
      }

      const promotionCodeReq: Record<string, unknown> = {
        materialId: resolvedUrl,
        chainType: 1,
        sceneId,
      };
      if (creds.positionId) {
        promotionCodeReq.positionId = Number(creds.positionId);
      }

      const result = await this.invokePromotionMethod(JD_METHOD_BYSUBUNIONID, promotionCodeReq);
      if (result.ok) {
        return this.successConvert(resolvedUrl, result.clickURL, 'bysubunionid');
      }
      lastFailure = result.failure;
      if (!result.failure.retryableSceneFallback) {
        break;
      }
    }

    if (lastFailure) {
      return this.failureFromPromotionApi(lastFailure);
    }
    return null;
  }

  private async convertViaCommon(
    creds: JdConfig,
    resolvedUrl: string
  ): Promise<ProviderConvertResult> {
    const promotionCodeReq: Record<string, unknown> = {
      materialId: resolvedUrl,
      siteId: creds.siteId,
      chainType: 1,
    };
    if (creds.positionId) {
      promotionCodeReq.positionId = Number(creds.positionId);
    }

    const result = await this.invokePromotionMethod(JD_METHOD_COMMON, promotionCodeReq);
    if (result.ok) {
      return this.successConvert(resolvedUrl, result.clickURL, 'common');
    }
    return this.failureFromPromotionApi(result.failure);
  }

  private successConvert(
    resolvedUrl: string,
    clickURL: string,
    via: 'bysubunionid' | 'common'
  ): ProviderConvertResult {
    const skuId = extractJdSku(resolvedUrl);
    return {
      ok: true,
      promotionUrl: clickURL,
      deepLink: skuId
        ? `openapp.jdmobile://virtual?params=${encodeURIComponent(JSON.stringify({category: 'jump', des: 'm', url: clickURL}))}`
        : null,
      materialTitle: skuId ? `京东商品 #${skuId}` : '京东推广商品',
      materialId: skuId,
      estimatedCommission: null,
      currency: 'CNY',
      source: 'provider_api',
      notice:
        via === 'bysubunionid'
          ? '由京东联盟 bysubunionid.get 生成推广链接（优先 clickURL）。是否计佣以联盟订单查询与结算规则为准，接口成功不代表已结算佣金。'
          : '由京东联盟 common.get 生成推广链接。是否计佣以联盟订单与结算规则为准。',
    };
  }

  async convert(materialUrl: string, _rawText?: string): Promise<ProviderConvertResult> {
    const creds = getJdConfig(this.env);
    if (!isJdConfigured(creds)) {
      const mode = creds ? getPromotionMode(creds) : 'social';
      return {
        ok: false,
        code: 'PROVIDER_NOT_CONFIGURED',
        message:
          mode === 'common'
            ? '京东联盟 common 模式需 JD_CONFIG 含 appKey、appSecret、siteId。'
            : '京东联盟 social 模式需 JD_CONFIG 含 appKey、appSecret（默认 bysubunionid.get）。',
        nextStep: '在 Cloudflare Workers 设置 JD_CONFIG Secret，参见 README。',
      };
    }

    let resolvedUrl = materialUrl;
    const parsed = new URL(materialUrl);
    if (isDomainInAllowlist(parsed.hostname, JD_SHORT_DOMAINS)) {
      const safe = await resolveAllowlistedShortUrl(materialUrl, JD_DOMAINS, 3);
      resolvedUrl = safe.finalUrl;
    }

    const mode = getPromotionMode(creds!);
    if (mode === 'common') {
      return this.convertViaCommon(creds!, resolvedUrl);
    }

    const socialRes = await this.convertViaBysubunionid(creds!, resolvedUrl);
    if (socialRes) {
      return socialRes;
    }

    return {
      ok: false,
      code: 'UPSTREAM_FAILURE',
      message: '社交导购转链未完成（sceneId 回退不可用）。',
      nextStep:
        'sceneId=1 仅支持联盟商品 ID/链接，不能将京东 SKU 当作联盟商品 ID；请确认 sceneId=2 权限或联系联盟开通 bysubunionid 场景。',
    };
  }

  private async fetchOrderPage(
    startStr: string,
    endStr: string,
    pageIndex: number
  ): Promise<JdOrderPageFetchResult> {
    if (this.testPageFetcher) {
      return this.testPageFetcher(startStr, endStr, pageIndex);
    }
    const apiRes = await this.callJdApi('jd.union.open.order.row.query', {
      orderReq: {
        pageIndex,
        pageSize: PAGE_SIZE,
        type: 3,
        startTime: startStr,
        endTime: endStr,
      },
    });

    if (apiRes.ok === false) {
      return {ok: false, message: apiRes.message};
    }

    const wrapper = apiRes.payload.jd_union_open_order_row_query_responce as
      | {queryResult?: string}
      | undefined;

    if (!wrapper?.queryResult) {
      return {ok: false, message: '京东订单行接口返回结构异常。'};
    }

    let parsedResult: {
      code?: number;
      message?: string;
      data?: Array<Record<string, unknown>>;
    };
    try {
      parsedResult = JSON.parse(wrapper.queryResult);
    } catch {
      return {ok: false, message: '京东订单响应 JSON 解析失败。'};
    }

    if (parsedResult.code !== 200) {
      return {
        ok: false,
        message: `${parsedResult.message || '订单查询失败'} (code: ${parsedResult.code})`,
      };
    }

    const rawList = Array.isArray(parsedResult.data) ? parsedResult.data : [];
    const orders = rawList.map(mapRawOrderRow);
    const hasMore = rawList.length >= PAGE_SIZE;
    return {ok: true, orders, hasMore};
  }

  /**
   * Paginate one JD order time window with a hard cap on API calls.
   * Official rule: page full (pageSize) => likely more pages; empty partial page => done.
   */
  async fetchOrderWindowPages(
    windowStart: string,
    windowEnd: string,
    startPageIndex: number,
    maxApiRequests: number
  ): Promise<{
    outcome: 'completed' | 'partial' | 'failed';
    orders: NormalizedSyncedOrder[];
    requestsUsed: number;
    nextPageIndex: number | null;
    errorMessage?: string;
  }> {
    if (!this.isConfigured()) {
      return {
        outcome: 'failed',
        orders: [],
        requestsUsed: 0,
        nextPageIndex: null,
        errorMessage: 'BLOCKED: 未配置 JD_CONFIG',
      };
    }
    if (maxApiRequests <= 0) {
      return {
        outcome: 'partial',
        orders: [],
        requestsUsed: 0,
        nextPageIndex: startPageIndex,
        errorMessage: 'API 请求预算已用尽',
      };
    }

    const startStr = formatShanghaiTimestamp(new Date(windowStart));
    const endStr = formatShanghaiTimestamp(new Date(windowEnd));
    const allOrders: NormalizedSyncedOrder[] = [];
    let pageIndex = startPageIndex;
    let requestsUsed = 0;
    let hasMore = true;

    while (hasMore) {
      if (requestsUsed >= maxApiRequests) {
        return {
          outcome: 'partial',
          orders: allOrders,
          requestsUsed,
          nextPageIndex: pageIndex,
          errorMessage: 'API 请求预算已用尽',
        };
      }

      const page = await this.fetchOrderPage(startStr, endStr, pageIndex);
      requestsUsed += 1;

      if (page.ok === false) {
        return {
          outcome: 'failed',
          orders: allOrders,
          requestsUsed,
          nextPageIndex: null,
          errorMessage: page.message,
        };
      }

      allOrders.push(...page.orders);
      hasMore = page.hasMore;
      if (!hasMore) {
        return {
          outcome: 'completed',
          orders: allOrders,
          requestsUsed,
          nextPageIndex: null,
        };
      }
      pageIndex += 1;
    }

    return {
      outcome: 'completed',
      orders: allOrders,
      requestsUsed,
      nextPageIndex: null,
    };
  }

  async syncOrders(windowStart: string, windowEnd: string): Promise<ProviderOrderSyncResult> {
    if (!this.isConfigured()) {
      return {
        status: 'blocked',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage: 'BLOCKED: 未配置 JD_CONFIG，无法调用 jd.union.open.order.row.query。',
      };
    }

    const bounded = await this.fetchOrderWindowPages(windowStart, windowEnd, 1, 30);
    if (bounded.outcome === 'failed') {
      return {
        status: 'failed',
        source: 'provider_api',
        watermark: null,
        orders: [],
        errorMessage: bounded.errorMessage,
      };
    }
    if (bounded.outcome === 'partial') {
      return {
        status: 'failed',
        source: 'provider_api',
        watermark: null,
        orders: bounded.orders,
        errorMessage:
          bounded.errorMessage ||
          `窗口未完整同步（停在第 ${bounded.nextPageIndex} 页），不得标记为 success。`,
      };
    }

    return {
      status: 'success',
      source: 'provider_api',
      watermark: windowEnd,
      orders: bounded.orders,
    };
  }

  async probe(): Promise<ProviderProbeResult> {
    const checkedAt = new Date().toISOString();
    if (!this.isConfigured()) {
      return {
        ok: false,
        verificationState: 'not_configured',
        message: 'BLOCKED: 尚未配置 Worker Secret JD_CONFIG。',
        checkedAt,
      };
    }

    const end = new Date();
    const start = new Date(end.getTime() - 10 * 60_000);
    const res = await this.syncOrders(start.toISOString(), end.toISOString());
    if (res.status === 'success') {
      return {
        ok: true,
        verificationState: 'verified',
        message: `PASS: 京东联盟 API 签名与连通性探测完成（近 10 分钟返回 ${res.orders.length} 条订单行；未做真实下单验证）。`,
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