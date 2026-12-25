import type {
  ProviderCapabilities,
  ProviderVerificationState,
} from '../../src/shared/contracts.ts';
import {isDomainInAllowlist} from '../security/guards.ts';
import type {
  AffiliateProvider,
  ProviderConvertResult,
  ProviderCredentialSummary,
  ProviderOrderSyncResult,
  ProviderProbeResult,
} from './types.ts';

class PlannedAffiliateProvider implements AffiliateProvider {
  readonly enabled = false;
  readonly dataOrigin = 'provider_api' as const;
  readonly tier = 'P1' as const;
  readonly capabilities: ProviderCapabilities = {
    detect: true,
    resolve: false,
    convert: false,
    orderSync: false,
    commissionEstimate: false,
    deepLink: false,
  };

  constructor(
    public readonly id: 'taobao' | 'pdd',
    public readonly name: string,
    public readonly supportedDomains: string[],
    public readonly note: string,
    private readonly plannedPhase: string
  ) {}

  isConfigured(): boolean {
    return false;
  }

  getVerificationState(): ProviderVerificationState {
    return 'planned';
  }

  getCredentialSummary(): ProviderCredentialSummary {
    return {
      hasAppKey: false,
      hasAppSecret: false,
      hasSiteOrPositionId: false,
      attributionLabel: `${this.plannedPhase} 规划接入`,
    };
  }

  detect(url: URL): boolean {
    return isDomainInAllowlist(url.hostname, this.supportedDomains);
  }

  async convert(_materialUrl: string, _rawText?: string): Promise<ProviderConvertResult> {
    return {
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      message: `已识别为${this.name}链接，但该平台适配器计划在 ${this.plannedPhase} 阶段接入。`,
      nextStep: '您可以直接点击下方原始链接继续购物（非推广链接），后续完成该联盟权限申请后即可无缝启用。',
    };
  }

  async syncOrders(_windowStart: string, _windowEnd: string): Promise<ProviderOrderSyncResult> {
    return {
      status: 'blocked',
      source: 'provider_api',
      watermark: null,
      orders: [],
      errorMessage: `BLOCKED: ${this.name} 尚未接入（规划于 ${this.plannedPhase}），不会生成模拟订单。`,
    };
  }

  async probe(): Promise<ProviderProbeResult> {
    return {
      ok: false,
      verificationState: 'planned',
      message: `NOT_VERIFIED: ${this.name} 处于 ${this.plannedPhase} 规划阶段，当前仅提供域名识别与原链接降级。`,
      checkedAt: new Date().toISOString(),
    };
  }
}

export const taobaoPlannedProvider = new PlannedAffiliateProvider(
  'taobao',
  '淘宝 / 天猫联盟',
  ['item.taobao.com', 'detail.tmall.com', 'm.tb.cn', 'e.tb.cn', 's.click.taobao.com'],
  'P4 阶段计划接入；当前仅识别链接并降级返回原链接，避免伪装转链成功。',
  'P4'
);

export const pddPlannedProvider = new PlannedAffiliateProvider(
  'pdd',
  '拼多多 / 多多进宝',
  ['mobile.yangkeduo.com', 'yangkeduo.com', 'p.pinduoduo.com'],
  'P5 阶段计划接入；当前仅识别链接并降级返回原链接。',
  'P5'
);
