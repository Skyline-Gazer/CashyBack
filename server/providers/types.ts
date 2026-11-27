import type {
  ConvertErrorCode,
  DataOrigin,
  EstimatedCommission,
  OrderNormalizedStatus,
  PlatformId,
  ProviderCapabilities,
  ProviderVerificationState,
} from '../../src/shared/contracts.ts';

export interface ProviderConvertSuccess {
  ok: true;
  promotionUrl: string;
  deepLink: string | null;
  materialTitle: string | null;
  materialId: string | null;
  estimatedCommission: EstimatedCommission | null;
  currency: string;
  source: DataOrigin;
  notice: string;
}

export interface ProviderConvertFailure {
  ok: false;
  code: ConvertErrorCode;
  message: string;
  nextStep: string;
}

export type ProviderConvertResult = ProviderConvertSuccess | ProviderConvertFailure;

export interface NormalizedSyncedOrder {
  providerOrderId: string;
  providerOrderLineId: string;
  source: DataOrigin;
  itemTitle: string;
  skuId: string | null;
  rawStatus: string;
  normalizedStatus: OrderNormalizedStatus;
  paidAmountMinor: number;
  estimatedCommissionMinor: number;
  settledCommissionMinor: number;
  currency: string;
  scale: number;
  orderedAt: string;
  settledAt: string | null;
  rawSummary: Record<string, unknown>;
}

export interface ProviderOrderSyncResult {
  status: 'success' | 'failed' | 'blocked';
  source: DataOrigin;
  watermark: string | null;
  orders: NormalizedSyncedOrder[];
  errorMessage?: string;
}

export interface ProviderProbeResult {
  ok: boolean;
  verificationState: ProviderVerificationState;
  message: string;
  checkedAt: string;
}

export interface ProviderCredentialSummary {
  hasAppKey: boolean;
  hasAppSecret: boolean;
  hasSiteOrPositionId: boolean;
  attributionLabel: string;
}

export interface AffiliateProvider {
  readonly id: PlatformId;
  readonly name: string;
  readonly tier: 'P0' | 'P1' | 'TEST';
  readonly enabled: boolean;
  readonly dataOrigin: DataOrigin;
  readonly capabilities: ProviderCapabilities;
  readonly supportedDomains: string[];
  readonly note: string;

  isConfigured(): boolean;
  getVerificationState(): ProviderVerificationState;
  getCredentialSummary(): ProviderCredentialSummary;
  detect(url: URL): boolean;
  convert(materialUrl: string, rawText: string): Promise<ProviderConvertResult>;
  syncOrders(windowStart: string, windowEnd: string): Promise<ProviderOrderSyncResult>;
  probe(): Promise<ProviderProbeResult>;
}
