import {execSync} from 'node:child_process';
import {getPlatformProxy} from 'wrangler';
import type {Env} from '../server/env.ts';

let cachedEnv: Env | null = null;
let disposeProxy: (() => Promise<void>) | null = null;

export async function bootstrapTestD1(): Promise<Env> {
  if (cachedEnv) {
    return cachedEnv;
  }

  process.env.CI = process.env.CI || '1';

  execSync('pnpm wrangler d1 migrations apply cashyback-db --local', {
    stdio: 'pipe',
    cwd: process.cwd(),
  });

  const proxy = await getPlatformProxy<Env>({
    configPath: './wrangler.jsonc',
  });
  disposeProxy = proxy.dispose.bind(proxy);

  cachedEnv = {
    ...proxy.env,
    ENVIRONMENT: 'development',
    SANDBOX_ENABLED: 'true',
    JD_CONFIG: JSON.stringify({
      appKey: 'TEST',
      appSecret: 'TEST_SECRET',
      promotionMode: 'social',
      sceneId: 2,
    }),
  };
  return cachedEnv;
}

export async function teardownTestD1(): Promise<void> {
  if (disposeProxy) {
    await disposeProxy();
    disposeProxy = null;
  }
  cachedEnv = null;
}