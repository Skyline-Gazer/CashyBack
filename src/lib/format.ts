import type {ConvertSuccessResponse, PlatformId} from '../shared/contracts';

const LOCAL_HISTORY_KEY = 'cashback_local_recent_v1';
const MAX_LOCAL_HISTORY = 10;

export interface LocalRecentConversion {
  conversionId: string;
  platform: PlatformId;
  platformName: string;
  materialTitle: string | null;
  promotionUrl: string;
  originalUrl: string;
  source: 'provider_api' | 'sandbox_test';
  estimatedAmountMinor: number | null;
  currency: string;
  convertedAt: string;
}

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatMinorCurrency(
  amountMinor: number,
  currency = 'CNY',
  scale = 100
): string {
  const value = amountMinor / (scale || 100);
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : `${currency} `;
  return `${symbol}${value.toFixed(2)}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

export function previewDetectLinks(text: string): {
  count: number;
  domains: string[];
} {
  const regex =
    /https?:\/\/[^\s<>"'`\u3000\uFF0C\u3002\uFF01\uFF1F\u3001\uFF1B\uFF1A\u3010\u3011\uFF08\uFF09\u300A\u300B\u201C\u201D\u2018\u2019]+/gi;
  const matches = text.match(regex) ?? [];
  const domains = new Set<string>();
  const uniqueUrls = new Set<string>();

  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;!?]+$/g, '');
    try {
      const u = new URL(cleaned);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        uniqueUrls.add(u.toString());
        domains.add(u.hostname);
      }
    } catch {
      // Ignore invalid URL fragment
    }
  }
  return {count: uniqueUrls.size, domains: Array.from(domains)};
}

export function loadLocalRecentConversions(): LocalRecentConversion[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_LOCAL_HISTORY);
  } catch {
    return [];
  }
}

export function saveLocalRecentConversion(
  res: ConvertSuccessResponse
): LocalRecentConversion[] {
  const current = loadLocalRecentConversions();
  const nextItem: LocalRecentConversion = {
    conversionId: res.conversionId,
    platform: res.platform,
    platformName: res.platformName,
    materialTitle: res.materialTitle,
    promotionUrl: res.promotionUrl,
    originalUrl: res.originalUrl,
    source: res.source,
    estimatedAmountMinor: res.estimatedCommission?.amountMinor ?? null,
    currency: res.currency,
    convertedAt: res.convertedAt,
  };
  const merged = [
    nextItem,
    ...current.filter((item) => item.conversionId !== nextItem.conversionId),
  ].slice(0, MAX_LOCAL_HISTORY);

  try {
    window.localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota errors
  }
  return merged;
}

export function clearLocalRecentConversions(): void {
  try {
    window.localStorage.removeItem(LOCAL_HISTORY_KEY);
  } catch {
    // Ignore
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
