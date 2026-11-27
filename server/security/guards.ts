import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import {FORBIDDEN_ATTRIBUTION_KEYS} from '../../src/shared/contracts.ts';
import {getDb} from '../db/database.ts';

const IP_HASH_SALT = crypto.randomBytes(16).toString('hex');

export function hashClientIp(ip: string): string {
  return crypto
    .createHash('sha256')
    .update(`${IP_HASH_SALT}:${ip || 'unknown'}`)
    .digest('hex')
    .slice(0, 16);
}

export function recordSecurityEvent(
  eventType: string,
  detail: string,
  ip: string
): void {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO security_events (event_type, detail, ip_hash, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(eventType, detail.slice(0, 300), hashClientIp(ip), new Date().toISOString());
  } catch {
    // Non-fatal logging failure
  }
}

export function detectForbiddenAttributionKeys(
  body: unknown
): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return [];
  }
  const found: string[] = [];
  const forbiddenSet = new Set<string>(
    FORBIDDEN_ATTRIBUTION_KEYS.map((k) => k.toLowerCase())
  );
  for (const key of Object.keys(body as Record<string, unknown>)) {
    if (forbiddenSet.has(key.toLowerCase())) {
      found.push(key);
    }
  }
  return found;
}

/**
 * Extracts HTTP(S) candidate URLs from arbitrary share copy (including Chinese share texts).
 */
export function extractCandidateUrls(text: string): string[] {
  const regex = /https?:\/\/[^\s<>"'`\u3000\uFF0C\u3002\uFF01\uFF1F\u3001\uFF1B\uFF1A\u3010\u3011\uFF08\uFF09\u300A\u300B\u201C\u201D\u2018\u2019]+/gi;
  const matches = text.match(regex) ?? [];
  const seen = new Set<string>();
  const results: string[] = [];

  for (const raw of matches) {
    // Strip trailing ASCII punctuation that often wraps pasted URLs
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

/**
 * Masks potentially sensitive tokens/phones in stored material summaries.
 */
export function sanitizeMaterialSummary(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\b1[3-9]\d{9}\b/g, '1**********')
    .replace(/(token|cookie|auth|secret|key|password)=[^&\s]+/gi, '$1=[REDACTED]')
    .trim()
    .slice(0, 140);
}

/**
 * Checks if an IPv4 or IPv6 address belongs to loopback, private, link-local,
 * metadata, or non-routable space.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.toLowerCase().trim();

  if (cleaned.startsWith('::ffff:')) {
    const mappedV4 = cleaned.slice(7);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIp(mappedV4);
    }
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::1' || cleaned === '::') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // unique local fc00::/7
    if (
      cleaned.startsWith('fe8') ||
      cleaned.startsWith('fe9') ||
      cleaned.startsWith('fea') ||
      cleaned.startsWith('feb')
    ) {
      return true; // link-local fe80::/10
    }
    if (cleaned.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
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
  // Reject raw IP literals (v4 or bracketed v6)
  const stripped = host.replace(/^\[|\]$/g, '');
  if (net.isIP(stripped) !== 0) {
    return true;
  }
  return false;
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

/**
 * Controlled short-link resolver:
 * - Only allows HTTP(S) URLs on explicit domain allowlist
 * - Blocks IP literals, localhost, private/metadata DNS targets on EVERY hop
 * - Detects redirect cycles and caps at 3 hops with 3s timeout per hop
 */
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

    // DNS resolution check against private / loopback / metadata ranges
    const records = await dns.lookup(parsed.hostname, {all: true});
    if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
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
          'User-Agent': 'CashBack-Bot/1.0 (+https://github.com/Skyline-Gazer/CashBack-Bot)',
        },
      });
    } catch {
      // Upstream timeout or unreachable: return current URL without crashing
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

// Per-IP sliding-window rate limiter + daily global quota
const ipWindows = new Map<string, number[]>();

export function checkConvertRateAndQuota(ip: string): {
  allowed: boolean;
  reason?: string;
  remainingDaily: number;
} {
  const maxPerMin = Number(process.env.CONVERT_RATE_LIMIT_PER_MIN || 30);
  const dailyQuota = Number(process.env.CONVERT_DAILY_QUOTA || 2000);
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
  const row = db
    .prepare('SELECT request_count FROM daily_quota WHERE day_key = ?')
    .get(dayKey) as {request_count: number} | undefined;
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

  db.prepare(
    `INSERT INTO daily_quota (day_key, request_count) VALUES (?, 1)
     ON CONFLICT(day_key) DO UPDATE SET request_count = request_count + 1`
  ).run(dayKey);

  return {
    allowed: true,
    remainingDaily: Math.max(0, dailyQuota - currentCount - 1),
  };
}
