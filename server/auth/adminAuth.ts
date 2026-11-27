import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {getDb} from '../db/database.ts';
import {hashClientIp, recordSecurityEvent} from '../security/guards.ts';

// Ephemeral in-memory HMAC signing secret when SESSION_SECRET is not set
const SIGNING_KEY =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Brute-force protection on admin login
const loginAttempts = new Map<string, number[]>();

export function checkLoginRateLimit(ip: string): boolean {
  const key = hashClientIp(ip);
  const now = Date.now();
  const recent = (loginAttempts.get(key) ?? []).filter((ts) => now - ts < 10 * 60_000);
  if (recent.length >= 10) {
    loginAttempts.set(key, recent);
    return false;
  }
  recent.push(now);
  loginAttempts.set(key, recent);
  return true;
}

export function clearLoginRateLimit(ip: string): void {
  loginAttempts.delete(hashClientIp(ip));
}

function getEnvAdminPassword(): string | null {
  const val = process.env.ADMIN_PASSWORD?.trim();
  return val && val.length > 0 ? val : null;
}

function getClaimedAdminRecord(): {password_hash: string; salt: string} | null {
  const db = getDb();
  const row = db
    .prepare('SELECT password_hash, salt FROM admin_auth WHERE id = 1')
    .get() as {password_hash: string; salt: string} | undefined;
  return row ?? null;
}

export function getAuthMode(): {
  authMode: 'env_password' | 'claimed_password' | 'cf_access' | 'needs_setup';
  needsSetup: boolean;
} {
  if (process.env.CF_ACCESS_AUTH_ENABLED === 'true' && process.env.CF_ACCESS_ALLOWED_EMAIL) {
    return {authMode: 'cf_access', needsSetup: false};
  }
  if (getEnvAdminPassword()) {
    return {authMode: 'env_password', needsSetup: false};
  }
  if (getClaimedAdminRecord()) {
    return {authMode: 'claimed_password', needsSetup: false};
  }
  return {authMode: 'needs_setup', needsSetup: true};
}

function hashPasswordWithScrypt(password: string, salt: string): Buffer {
  return crypto.scryptSync(password, salt, 64, {N: 16384, r: 8, p: 1});
}

export function claimInitialAdminPassword(password: string): {ok: true} | {ok: false; error: string} {
  if (getEnvAdminPassword()) {
    return {ok: false, error: '服务端已通过环境变量配置管理员密码，无法使用首次引导。'};
  }
  if (password.length < 8 || password.length > 128) {
    return {ok: false, error: '管理员密码长度须在 8 至 128 个字符之间。'};
  }
  const db = getDb();
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = hashPasswordWithScrypt(password, salt).toString('hex');
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO admin_auth (id, password_hash, salt, claimed_at)
       VALUES (1, ?, ?, ?)`
    )
    .run(derived, salt, new Date().toISOString());

  if (info.changes === 0) {
    return {ok: false, error: '管理员密码已完成初始化，请直接登录。'};
  }
  return {ok: true};
}

export function verifyAdminPassword(password: string): boolean {
  const envPass = getEnvAdminPassword();
  if (envPass) {
    const a = crypto.createHash('sha256').update(password).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const claimed = getClaimedAdminRecord();
  if (!claimed) {
    return false;
  }
  const derived = hashPasswordWithScrypt(password, claimed.salt);
  const stored = Buffer.from(claimed.password_hash, 'hex');
  if (derived.length !== stored.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, stored);
}

export function issueAdminToken(): {token: string; expiresAt: string} {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({role: 'owner', exp})).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto
    .createHmac('sha256', SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return decoded.role === 'owner' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

export function isRequestAuthenticated(req: Request): boolean {
  // Optional Cloudflare Access header check when explicitly enabled
  if (process.env.CF_ACCESS_AUTH_ENABLED === 'true' && process.env.CF_ACCESS_ALLOWED_EMAIL) {
    const cfEmail = req.header('cf-access-authenticated-user-email');
    if (cfEmail && cfEmail.toLowerCase() === process.env.CF_ACCESS_ALLOWED_EMAIL.toLowerCase()) {
      return true;
    }
  }

  const authHeader = req.header('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice(7).trim();
  return verifyAdminToken(token);
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isRequestAuthenticated(req)) {
    recordSecurityEvent('ADMIN_UNAUTHORIZED', `${req.method} ${req.path}`, req.ip || '');
    res.status(401).json({
      ok: false,
      code: 'UNAUTHORIZED',
      message: '私有管理接口需要管理员认证。',
    });
    return;
  }
  next();
}
