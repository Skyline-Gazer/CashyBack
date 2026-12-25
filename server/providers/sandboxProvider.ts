import {createHash} from 'node:crypto';
import type {
  ProviderCapabilities,
  ProviderVerificationState,
} from '../../src/shared/contracts.ts';
import {isDomainInAllowlist} from '../security/guards.ts';
import {getDb} from '../db/context.ts';
import type {
  AffiliateProvider,
  NormalizedSyncedOrder,
  ProviderConvertResult,
  ProviderCredentialSummary,
  ProviderOrderSyncResult,
  ProviderProbeResult,
} from './types.ts';

const SANDBOX_DOMAINS = ['demo-mall.example', 'cashback-test.local'];

const SANDBOX_CATALOG: Record<string, {title: string; priceMinor: number; rateBps: number}> = {
  '10086': {
    title: 'Keychron Q1 Pro 无线铝坨坨机械键盘（沙箱测试商品）',
    priceMinor: 99800,
    rateBps: 450,
  },
  '20480': {
    title: 'Sony WH-1000XM5 头戴式降噪耳机（沙箱测试商品）',
    priceMinor: 199900,
    rateBps: 320,
  },
  '30990': {
    title: 'Anker 140W 氮化镓桌面充电站（沙箱测试商品）',
    priceMinor: 42900,
    rateBps: 500,
  },
};

function extractSandboxItemId(url: URL): string {
  const pathMatch = url.pathname.match(/\/item\/([a-zA-Z0-9_-]+)/i);
  if (pathMatch) return pathMatch[1];
  const qId = url.searchParams.get('id') || url.searchParams.get('sku');
  if (qId) return qId;
  return createHash('sha1').update(url.pathname).digest('hex').slice(0, 8);
}

/**
 * Second independent Provider mandated by SPEC FR-04 & §8.1 #1:
 * Verifies that core conversion, multi-platform routing, and idempotent order ledger
 * have zero hardcoding for JD. Every record is strictly labeled `sandbox_test`.
 */
export class SandboxContractProvider implements AffiliateProvider {
  readonly id = 'sandbox' as const;
  readonly name = '沙箱验证平台';
  readonly tier = 'TEST' as const;
  readonly enabled = true;
  readonly dataOrigin = 'sandbox_test' as const;
  readonly supportedDomains = SANDBOX_DOMAINS;
  readonly note =
    'FR-04 契约测试与幂等账本验证专用 Provider；支持完整转链、不可推广降级、多波次订单幂等与退款调账演练，数据与真实联盟完全隔离。';

  readonly capabilities: ProviderCapabilities = {
    detect: true,
    resolve: true,
    convert: true,
    orderSync: true,
    commissionEstimate: true,
    deepLink: true,
  };

  isConfigured(): boolean {
    return true;
  }

  getVerificationState(): ProviderVerificationState {
    return 'sandbox_only';
  }

  getCredentialSummary(): ProviderCredentialSummary {
    return {
      hasAppKey: true,
      hasAppSecret: true,
      hasSiteOrPositionId: true,
      attributionLabel: 'FIXED_OWNER_SANDBOX_POS_01（服务端固定）',
    };
  }

  detect(url: URL): boolean {
    return isDomainInAllowlist(url.hostname, this.supportedDomains);
  }

  async convert(materialUrl: string, _rawText?: string): Promise<ProviderConvertResult> {
    const parsed = new URL(materialUrl);
    const itemId = extractSandboxItemId(parsed);

    if (itemId.toLowerCase().includes('nopromo') || parsed.pathname.includes('nopromo')) {
      return {
        ok: false,
        code: 'NOT_PROMOTABLE',
        message: '该沙箱测试商品未加入推广计划（NOT_PROMOTABLE 契约用例）。',
        nextStep: '可直接使用下方原始商品链接访问（已明确标注为非推广链接）。',
      };
    }

    const catalogItem = SANDBOX_CATALOG[itemId];
    const title = catalogItem?.title ?? `沙箱契约测试商品 #${itemId}`;
    const priceMinor = catalogItem?.priceMinor ?? 29900;
    const rateBps = catalogItem?.rateBps ?? 400;
    const estMinor = Math.round((priceMinor * rateBps) / 10000);

    const sig = createHash('sha256')
      .update(`sandbox:${itemId}:OWNER_FIXED_POS_01`)
      .digest('hex')
      .slice(0, 12);

    const promotionUrl = `https://promo.demo-mall.example/go/${encodeURIComponent(itemId)}?owner_pos=OWNER_FIXED_POS_01&sig=${sig}`;

    return {
      ok: true,
      promotionUrl,
      deepLink: `demomall://product/${encodeURIComponent(itemId)}?ref=OWNER_FIXED_POS_01`,
      materialTitle: title,
      materialId: itemId,
      estimatedCommission: {
        amountMinor: estMinor,
        currency: 'CNY',
        scale: 100,
        rateBps,
        basis: `沙箱契约测试口径：参考价 ¥${(priceMinor / 100).toFixed(2)} × ${(rateBps / 100).toFixed(2)}%（非真实联盟返佣）`,
      },
      currency: 'CNY',
      source: 'sandbox_test',
      notice:
        '此结果为沙箱测试 Provider 生成（source: sandbox_test），仅用于验证多平台架构、快捷指令与账本对账链路，不代表真实联盟返佣承诺。',
    };
  }

  async syncOrders(_windowStart: string, windowEnd: string): Promise<ProviderOrderSyncResult> {
    // Count previous successful sandbox syncs to progress through deterministic verification waves:
    // Wave 1: 3 initial orders (estimated, pending, settled)
    // Wave 2: Idempotent re-sync + pending->settled + partial refund adjustment + 1 invalidated order
    // Wave 3+: Idempotent steady-state re-sync (0 duplicate commission increase)
    const db = getDb();
    const countRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sync_state WHERE provider_id = 'sandbox' AND status = 'success'`
      )
      .first<{cnt: number}>();
    const wave = (countRow?.cnt ?? 0) + 1;

    const baseTime = new Date('2026-11-24T10:15:00.000Z').toISOString();
    const day2Time = new Date('2026-11-25T14:30:00.000Z').toISOString();
    const day3Time = new Date('2026-11-26T09:45:00.000Z').toISOString();

    const orders: NormalizedSyncedOrder[] = [
      {
        providerOrderId: 'SBX-20261124-0001',
        providerOrderLineId: 'SBX-20261124-0001-L1',
        source: 'sandbox_test',
        itemTitle: SANDBOX_CATALOG['10086'].title,
        skuId: '10086',
        rawStatus: 'SETTLED_OK',
        normalizedStatus: 'settled',
        paidAmountMinor: 99800,
        estimatedCommissionMinor: 4491,
        settledCommissionMinor: 4491,
        currency: 'CNY',
        scale: 100,
        orderedAt: baseTime,
        settledAt: new Date('2026-11-26T02:00:00.000Z').toISOString(),
        rawSummary: {wave, rateBps: 450, note: '已完成结算'},
      },
      {
        providerOrderId: 'SBX-20261125-0002',
        providerOrderLineId: 'SBX-20261125-0002-L1',
        source: 'sandbox_test',
        itemTitle: SANDBOX_CATALOG['20480'].title,
        skuId: '20480',
        rawStatus: wave >= 2 ? 'SETTLED_AFTER_PARTIAL_REFUND' : 'PAID_AWAITING_RECEIPT',
        normalizedStatus: wave >= 2 ? 'settled' : 'estimated',
        paidAmountMinor: wave >= 2 ? 179900 : 199900,
        estimatedCommissionMinor: wave >= 2 ? 5757 : 6397,
        settledCommissionMinor: wave >= 2 ? 5757 : 0,
        currency: 'CNY',
        scale: 100,
        orderedAt: day2Time,
        settledAt: wave >= 2 ? new Date('2026-11-27T01:20:00.000Z').toISOString() : null,
        rawSummary: {
          wave,
          rateBps: 320,
          adjustment: wave >= 2 ? '部分价保退款 200 元，佣金由 ¥63.97 调整为 ¥57.57' : '已付款待确认收货',
        },
      },
      {
        providerOrderId: 'SBX-20261126-0003',
        providerOrderLineId: 'SBX-20261126-0003-L1',
        source: 'sandbox_test',
        itemTitle: SANDBOX_CATALOG['30990'].title,
        skuId: '30990',
        rawStatus: wave >= 2 ? 'REFUNDED_CANCELLED' : 'PENDING_PAYMENT',
        normalizedStatus: wave >= 2 ? 'invalidated' : 'pending',
        paidAmountMinor: 42900,
        estimatedCommissionMinor: wave >= 2 ? 0 : 2145,
        settledCommissionMinor: 0,
        currency: 'CNY',
        scale: 100,
        orderedAt: day3Time,
        settledAt: null,
        rawSummary: {
          wave,
          rateBps: 500,
          adjustment: wave >= 2 ? '订单全额退款失效，预估佣金清零' : '等待买家确认',
        },
      },
    ];

    if (wave >= 2) {
      orders.push({
        providerOrderId: 'SBX-20261127-0004',
        providerOrderLineId: 'SBX-20261127-0004-L1',
        source: 'sandbox_test',
        itemTitle: '飞利浦 27 英寸 4K Type-C 显示器（沙箱测试商品）',
        skuId: '40512',
        rawStatus: 'PAID_CONFIRMED',
        normalizedStatus: 'estimated',
        paidAmountMinor: 169900,
        estimatedCommissionMinor: 5097,
        settledCommissionMinor: 0,
        currency: 'CNY',
        scale: 100,
        orderedAt: new Date('2026-11-27T03:10:00.000Z').toISOString(),
        settledAt: null,
        rawSummary: {wave, rateBps: 300, note: '新增已付款待结算订单'},
      });
    }

    return {
      status: 'success',
      source: 'sandbox_test',
      watermark: windowEnd,
      orders,
    };
  }

  async probe(): Promise<ProviderProbeResult> {
    return {
      ok: true,
      verificationState: 'sandbox_only',
      message: 'PASS (SANDBOX): 沙箱契约测试 Provider 运行正常，可用于端到端架构与幂等账本验收。',
      checkedAt: new Date().toISOString(),
    };
  }
}
