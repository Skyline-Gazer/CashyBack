import {createHash} from 'node:crypto';
import {FORBIDDEN_ATTRIBUTION_KEYS} from '../../src/shared/contracts.ts';
import {getDb, getEnv} from '../db/context.ts';

let ipHashSalt: string | null = null;

function getIpHashSalt(): string {
  if (ipHashSalt) return ipHashSalt;
  try {
    const env = getEnv();
    ipHashSalt = env.IP_HASH_SALT?.trim() || 'cashyback-ip-v1';
  } catch {
    ipHashSalt = 'cashyback-ip-v1';
  }
  return ipHashSalt;
}

export function hashClientIp(ip: string): string {
  return createHash('sha256')
    .update(`${getIpHashSalt()}:${ip || 'unknown'}`)
    .digest('hex')
    .slice(0, 16);
}

export async function recordSecurityEvent(
  eventType: string,
  detail: string,
  ip: string
): Promise<void> {
  try {
    const db = getDb();
    await db
      .prepare(
        `INSERT INTO security_events (event_type, detail, ip_hash, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(eventType, detail.slice(0, 300), hashClientIp(ip), new Date().toISOString())
      .run();
  } catch {
    // Non-fatal
  }
}

export function detectForbiddenAttributionKeys(body: unknown): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return [];
  }
  const found: string[] = [];
  const forbiddenSet = new Set<string>(FORBIDDEN_ATTRIBUTION_KEYS.map((k) => k.toLowerCase()));
  for (const key of Object.keys(body as Record<string, unknown>)) {
    if (forbiddenSet.has(key.toLowerCase())) {
      found.push(key);
    }
  }
  return found;
}

export function extractCandidateUrls(text: string): string[] {
  const regex =
    /https?:\/\/[^\s<>"'`\u3000\uFF0C\u3002\uFF01\uFF1F\u3001\uFF1B\uFF1A\u3010\u3011\uFF08\uFF09\u300A\u300B\u201C\u201D\u2018\u2019]+/gi;
  const matches = text.match(regex) ?? [];
  const seen = new Set<string>();
  const results: string[] = [];

  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;!?]+$/g, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        continue;
      }
      const normalized = parsed.toString();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        results.push(normalized);
      }
    } catch {
      // Ignore malformed URL fragments
    }
  }
  return results;
}

export function sanitizeMaterialSummary(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\b1[3-9]\d{9}\b/g, '1**********')
    .replace(/(token|cookie|auth|secret|key|password)=[^&\s]+/gi, '$1=[REDACTED]')
    .trim()
    .slice(0, 140);
}

function parseIPv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return parts as [number, number, number, number];
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.toLowerCase().trim();

  if (cleaned.startsWith('::ffff:')) {
    const mappedV4 = cleaned.slice(7);
    const v4 = parseIPv4(mappedV4);
    if (v4) return isPrivateOrReservedIp(mappedV4);
  }

  const v4 = parseIPv4(cleaned);
  if (v4) {
    const [a, b] = v4;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (cleaned === '::1' || cleaned === '::') return true;
  if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(cleaned)) return true;
  if (cleaned.startsWith('ff')) return true;
  if (cleaned.includes(':')) return false;
  return true;
}

function looksLikeIpLiteral(host: string): boolean {
  const stripped = host.replace(/^\[|\]$/g, '');
  if (parseIPv4(stripped)) return true;
  if (stripped.includes(':')) return true;
  return false;
}

export function isForbiddenHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    return true;
  }
  return looksLikeIpLiteral(host);
}

export function isDomainInAllowlist(hostname: string, allowlist: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return allowlist.some((allowed) => {
    const clean = allowed.toLowerCase();
    return host === clean || host.endsWith(`.${clean}`);
  });
}

export interface SafeRedirectResult {
  finalUrl: string;
  hops: number;
  resolved: boolean;
}

async function dnsLookupAddresses(hostname: string): Promise<string[]> {
  const types = ['A', 'AAAA'] as const;
  const addresses: string[] = [];
  for (const type of types) {
    try {
      const res = await fetch(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
        {headers: {Accept: 'application/dns-json'}}
      );
      if (!res.ok) continue;
      const data = (await res.json()) as {Answer?: Array<{data: string}>};
      for (const ans of data.Answer || []) {
        if (ans.data) addresses.push(ans.data.replace(/\.$/, ''));
      }
    } catch {
      // ignore per-record failure
    }
  }
  return addresses;
}

export async function resolveAllowlistedShortUrl(
  inputUrl: string,
  allowedDomains: string[],
  maxHops = 3
): Promise<SafeRedirectResult> {
  let current = inputUrl;
  const visited = new Set<string>();

  for (let hop = 0; hop < maxHops; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      throw new Error('SSRF_BLOCKED:INVALID_URL');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('SSRF_BLOCKED:SCHEME');
    }

    if (isForbiddenHostname(parsed.hostname)) {
      throw new Error('SSRF_BLOCKED:HOST');
    }

    if (!isDomainInAllowlist(parsed.hostname, allowedDomains)) {
      throw new Error('SSRF_BLOCKED:ALLOWLIST');
    }

    if (visited.has(parsed.toString())) {
      throw new Error('SSRF_BLOCKED:REDIRECT_LOOP');
    }
    visited.add(parsed.toString());

    const records = await dnsLookupAddresses(parsed.hostname);
    if (!records.length || records.some((r) => isPrivateOrReservedIp(r))) {
      throw new Error('SSRF_BLOCKED:PRIVATE_IP');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    let response: Response;
    try {
      response = await fetch(parsed.toString(), {
        method: 'HEAD',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'CashyBack/1.0 (+https://github.com/Skyline-Gazer/CashyBack)',
        },
      });
    } catch {
      return {finalUrl: parsed.toString(), hops: hop, resolved: hop > 0};
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return {finalUrl: parsed.toString(), hops: hop, resolved: hop > 0};
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, parsed);
      } catch {
        throw new Error('SSRF_BLOCKED:BAD_REDIRECT');
      }
      if (
        (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') ||
        isForbiddenHostname(nextUrl.hostname) ||
        !isDomainInAllowlist(nextUrl.hostname, allowedDomains)
      ) {
        throw new Error('SSRF_BLOCKED:REDIRECT_TARGET');
      }
      current = nextUrl.toString();
      continue;
    }

    return {finalUrl: parsed.toString(), hops: hop, resolved: hop > 0};
  }

  return {finalUrl: current, hops: maxHops, resolved: true};
}

const ipWindows = new Map<string, number[]>();
const CONVERT_RATE_LIMIT_PER_MIN = 30;
const CONVERT_DAILY_QUOTA = 2000;

export async function checkConvertRateAndQuota(ip: string): Promise<{
  allowed: boolean;
  reason?: string;
  remainingDaily: number;
}> {
  const maxPerMin = CONVERT_RATE_LIMIT_PER_MIN;
  const dailyQuota = CONVERT_DAILY_QUOTA;
  const now = Date.now();
  const key = hashClientIp(ip);

  const timestamps = (ipWindows.get(key) ?? []).filter((ts) => now - ts < 60_000);
  if (timestamps.length >= maxPerMin) {
    ipWindows.set(key, timestamps);
    return {
      allowed: false,
      reason: `请求过于频繁（单分钟上限 ${maxPerMin} 次），请稍后再试。`,
      remainingDaily: 0,
    };
  }

  const db = getDb();
  const dayKey = new Date().toISOString().slice(0, 10);
  const row = await db
    .prepare('SELECT request_count FROM daily_quota WHERE day_key = ?')
    .bind(dayKey)
    .first<{request_count: number}>();
  const currentCount = row?.request_count ?? 0;

  if (currentCount >= dailyQuota) {
    return {
      allowed: false,
      reason: `今日全局公开转链配额（${dailyQuota} 次）已达上限，保护联盟 API 费用安全。`,
      remainingDaily: 0,
    };
  }

  timestamps.push(now);
  ipWindows.set(key, timestamps);

  await db
    .prepare(
      `INSERT INTO daily_quota (day_key, request_count) VALUES (?, 1)
       ON CONFLICT(day_key) DO UPDATE SET request_count = request_count + 1`
    )
    .bind(dayKey)
    .run();

  return {
    allowed: true,
    remainingDaily: Math.max(0, dailyQuota - currentCount - 1),
  };
}