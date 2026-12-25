import {createRemoteJWKSet, jwtVerify} from 'jose';
import type {Context} from 'hono';
import type {Env} from '../env.ts';
import {recordSecurityEvent} from '../security/guards.ts';

type AccessVariables = {accessEmail?: string};

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(teamDomain: string) {
  const key = teamDomain.toLowerCase();
  let jwks = jwksCache.get(key);
  if (!jwks) {
    const url = `https://${teamDomain}/cdn-cgi/access/certs`;
    jwks = createRemoteJWKSet(new URL(url));
    jwksCache.set(key, jwks);
  }
  return jwks;
}

function isProduction(env: Env): boolean {
  return (env.ENVIRONMENT || 'production').toLowerCase() === 'production';
}

export async function verifyCloudflareAccessJwt(
  token: string,
  env: Env
): Promise<{ok: true; email: string} | {ok: false; reason: string}> {
  const aud = env.CF_ACCESS_AUD?.trim();
  const team = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  if (!aud || !team) {
    return {ok: false, reason: 'missing_cf_access_config'};
  }

  try {
    const {payload} = await jwtVerify(token, getJwks(team), {
      audience: aud,
      issuer: `https://${team}`,
    });
    const email =
      (typeof payload.email === 'string' && payload.email) ||
      (typeof payload.sub === 'string' && payload.sub) ||
      '';
    if (!email) {
      return {ok: false, reason: 'missing_email_claim'};
    }
    return {ok: true, email};
  } catch {
    return {ok: false, reason: 'invalid_jwt'};
  }
}

function extractAccessJwt(c: Context<{Bindings: Env; Variables: AccessVariables}>): string | null {
  const assertion = c.req.header('Cf-Access-Jwt-Assertion');
  if (assertion) return assertion;
  const cookie = c.req.header('CF_Authorization') || c.req.header('Cookie');
  if (cookie?.includes('CF_Authorization=')) {
    const match = cookie.match(/CF_Authorization=([^;]+)/);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return null;
}

function verifyLocalDevAdmin(c: Context<{Bindings: Env; Variables: AccessVariables}>): boolean {
  const env = c.env;
  if (isProduction(env)) return false;
  const secret = env.LOCAL_DEV_ADMIN_SECRET?.trim();
  if (!secret || secret.length < 16) return false;

  const auth = c.req.header('Authorization');
  if (auth?.startsWith('Bearer ') && auth.slice(7).trim() === secret) {
    return true;
  }
  const devHeader = c.req.header('X-CashyBack-Dev-Admin');
  return devHeader === secret;
}

export async function isAdminAuthenticated(
  c: Context<{Bindings: Env; Variables: AccessVariables}>
): Promise<boolean> {
  const jwt = extractAccessJwt(c);
  if (jwt) {
    const verified = await verifyCloudflareAccessJwt(jwt, c.env);
    if (verified.ok) {
      c.set('accessEmail', verified.email);
      return true;
    }
  }

  if (verifyLocalDevAdmin(c)) {
    c.set('accessEmail', 'local-dev');
    return true;
  }

  return false;
}

export function getAuthMode(env: Env): {
  authMode: 'cf_access' | 'local_dev';
  needsSetup: boolean;
  accessConfigured: boolean;
} {
  const accessConfigured = Boolean(
    env.CF_ACCESS_AUD?.trim() && env.CF_ACCESS_TEAM_DOMAIN?.trim()
  );
  if (!isProduction(env) && env.LOCAL_DEV_ADMIN_SECRET?.trim()) {
    return {authMode: 'local_dev', needsSetup: false, accessConfigured};
  }
  return {authMode: 'cf_access', needsSetup: false, accessConfigured};
}

export async function requireAdminAuth(
  c: Context<{Bindings: Env; Variables: AccessVariables}>,
  next: () => Promise<void>
): Promise<Response | void> {
  const env = c.env;
  const mode = getAuthMode(env);

  if (isProduction(env) && !mode.accessConfigured) {
    recordSecurityEvent(
      'ADMIN_UNAUTHORIZED',
      'Production missing CF Access configuration',
      c.req.header('CF-Connecting-IP') || c.req.header('x-forwarded-for') || ''
    );
    return c.json(
      {
        ok: false,
        code: 'UNAUTHORIZED',
        message: '生产环境未配置 Cloudflare Access，管理接口已默认拒绝。',
      },
      401
    );
  }

  const ok = await isAdminAuthenticated(c);
  if (!ok) {
    recordSecurityEvent(
      'ADMIN_UNAUTHORIZED',
      `${c.req.method} ${c.req.path}`,
      c.req.header('CF-Connecting-IP') || c.req.header('x-forwarded-for') || ''
    );
    return c.json(
      {
        ok: false,
        code: 'UNAUTHORIZED',
        message: '私有管理接口需要 Cloudflare Access 认证（本地开发可配置 LOCAL_DEV_ADMIN_SECRET）。',
      },
      401
    );
  }
  await next();
}