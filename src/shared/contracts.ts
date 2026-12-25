import {z} from 'zod';

export type PlatformId = 'jd' | 'sandbox' | 'taobao' | 'pdd';

export type DataOrigin = 'provider_api' | 'sandbox_test';

export type OrderNormalizedStatus =
  | 'estimated'
  | 'pending'
  | 'settled'
  | 'invalidated';

export type ProviderVerificationState =
  | 'verified'
  | 'not_configured'
  | 'sandbox_only'
  | 'planned'
  | 'error';

export type ConvertErrorCode =
  | 'INVALID_REQUEST'
  | 'UNSUPPORTED_PLATFORM'
  | 'AMBIGUOUS_INPUT'
  | 'INVALID_MATERIAL'
  | 'NOT_PROMOTABLE'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_PERMISSION_DENIED'
  | 'UPSTREAM_FAILURE'
  | 'RATE_LIMITED'
  | 'SSRF_BLOCKED';

export interface ProviderCapabilities {
  detect: boolean;
  resolve: boolean;
  convert: boolean;
  orderSync: boolean;
  commissionEstimate: boolean;
  deepLink: boolean;
}

export interface PublicProviderInfo {
  id: PlatformId;
  name: string;
  tier: 'P0' | 'P1' | 'TEST';
  enabled: boolean;
  configured: boolean;
  verificationState: ProviderVerificationState;
  dataOrigin: DataOrigin;
  capabilities: ProviderCapabilities;
  supportedDomains: string[];
  note: string;
}

export interface EstimatedCommission {
  amountMinor: number;
  currency: string;
  scale: number; // e.g., 100 means minor unit = 0.01 CNY (分)
  rateBps: number | null; // basis points: 350 = 3.50%
  basis: string;
}

export interface CandidateLink {
  url: string;
  domain: string;
  detectedPlatform: PlatformId | null;
  platformName: string | null;
}

export interface ConvertSuccessResponse {
  ok: true;
  requestId: string;
  conversionId: string;
  status: 'converted';
  platform: PlatformId;
  platformName: string;
  promotionUrl: string;
  deepLink: string | null;
  originalUrl: string;
  materialTitle: string | null;
  materialId: string | null;
  estimatedCommission: EstimatedCommission | null;
  currency: string;
  source: DataOrigin;
  convertedAt: string;
  notice: string;
}

export interface ConvertErrorResponse {
  ok: false;
  requestId: string;
  code: ConvertErrorCode;
  message: string;
  nextStep: string;
  platform?: PlatformId | null;
  fallbackUrl?: string | null;
  fallbackNotice?: string | null;
  candidates?: CandidateLink[];
}

export type ConvertResponse = ConvertSuccessResponse | ConvertErrorResponse;

export const FORBIDDEN_ATTRIBUTION_KEYS = [
  'appKey',
  'app_key',
  'secret',
  'appSecret',
  'app_secret',
  'unionId',
  'union_id',
  'positionId',
  'position_id',
  'siteId',
  'site_id',
  'pid',
  'subId',
  'sub_id',
  'subUnionId',
  'sub_union_id',
] as const;

export const ConvertRequestSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1, '请输入商品链接或分享文案')
      .max(2000, '输入内容不能超过 2000 字符'),
    selectedUrl: z.string().trim().url('候选链接格式无效').max(1000).optional(),
  })
  .strict();

export interface LedgerTotalsByCurrency {
  currency: string;
  scale: number;
  estimatedMinor: number;
  pendingMinor: number;
  settledMinor: number;
  invalidatedMinor: number;
  orderCount: number;
  lastSyncedAt: string | null;
  dataOrigin: DataOrigin;
}

export interface ConversionRecordDTO {
  id: string;
  platform: PlatformId;
  source: DataOrigin;
  materialSummary: string;
  materialId: string | null;
  originalUrl: string | null;
  promotionUrl: string | null;
  status: 'converted' | 'failed' | 'ambiguous';
  errorCode: string | null;
  estimatedCommissionMinor: number | null;
  currency: string;
  latencyMs: number;
  createdAt: string;
}

export interface OrderRecordDTO {
  id: number;
  providerId: PlatformId;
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
  updatedAt: string;
  adjustmentCount: number;
}

export interface SyncStateDTO {
  id: number;
  providerId: PlatformId;
  source: DataOrigin;
  windowStart: string;
  windowEnd: string;
  watermark: string | null;
  status: 'success' | 'partial' | 'failed' | 'blocked';
  fetchedCount: number;
  upsertedCount: number;
  adjustedCount: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface AdminProviderStatusDTO extends PublicProviderInfo {
  credentialSummary: {
    hasAppKey: boolean;
    hasAppSecret: boolean;
    hasSiteOrPositionId: boolean;
    attributionLabel: string;
  };
  lastProbeAt: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  conversionCount: number;
  orderCount: number;
}

export interface SecurityEventDTO {
  id: number;
  eventType: string;
  detail: string;
  ipHash: string;
  createdAt: string;
}

export interface AdminAuthStatusDTO {
  authenticated: boolean;
  authMode: 'cf_access' | 'local_dev';
  needsSetup: boolean;
  accessConfigured?: boolean;
  repoUrl: string;
}
