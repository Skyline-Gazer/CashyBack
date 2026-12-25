import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const PORT = Number(process.env.SMOKE_PORT || 8791);
const DEV_SECRET = 'local-dev-smoke-secret-32chars';

async function waitForServer(url: string, attempts = 90): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 401) return;
    } catch {
      // retry
    }
    await sleep(500);
  }
  throw new Error(`Server not ready: ${url}`);
}

async function main() {
  const child = spawn(
    'pnpm',
    [
      'wrangler',
      'dev',
      '--port',
      String(PORT),
      '--ip',
      '127.0.0.1',
      '--var',
      'ENVIRONMENT:development',
      '--var',
      'SANDBOX_ENABLED:true',
      '--var',
      `LOCAL_DEV_ADMIN_SECRET:${DEV_SECRET}`,
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        CI: '1',
        ENVIRONMENT: 'development',
        SANDBOX_ENABLED: 'true',
        LOCAL_DEV_ADMIN_SECRET: DEV_SECRET,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  const logs: string[] = [];
  child.stdout?.on('data', (d) => logs.push(String(d)));
  child.stderr?.on('data', (d) => logs.push(String(d)));

  try {
    const base = `http://127.0.0.1:${PORT}`;
    await waitForServer(`${base}/api/v1/providers`);

    const providers = await fetch(`${base}/api/v1/providers`);
    assertStatus(providers, 200);
    const provJson = (await providers.json()) as {ok: boolean};
    if (!provJson.ok) throw new Error('providers not ok');

    const home = await fetch(`${base}/`);
    assertStatus(home, 200);
    const homeHtml = await home.text();
    if (!homeHtml.includes('<!DOCTYPE html') && !homeHtml.includes('<html')) {
      throw new Error('GET / did not return SPA html');
    }

    const admin = await fetch(`${base}/admin`);
    assertStatus(admin, 200);

    const convertSandbox = await fetch(`${base}/api/v1/convert`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({text: 'https://demo-mall.example/item/10086'}),
    });
    assertStatus(convertSandbox, 200);
    const conv = (await convertSandbox.json()) as {ok: boolean};
    if (!conv.ok) throw new Error('sandbox convert failed');

    const convertJd = await fetch(`${base}/api/v1/convert`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({text: 'https://item.jd.com/100012043978.html'}),
    });
    assertStatus(convertJd, 503);
    const jdBody = (await convertJd.json()) as {code?: string};
    if (jdBody.code !== 'PROVIDER_NOT_CONFIGURED') {
      throw new Error(`expected PROVIDER_NOT_CONFIGURED, got ${jdBody.code}`);
    }

    const adminDenied = await fetch(`${base}/api/v1/admin/orders`);
    assertStatus(adminDenied, 401);

    const badJwt = await fetch(`${base}/api/v1/admin/orders`, {
      headers: {'Cf-Access-Jwt-Assertion': 'not.a.valid.jwt.token'},
    });
    assertStatus(badJwt, 401);

    const adminOk = await fetch(`${base}/api/v1/admin/auth/status`, {
      headers: {Authorization: `Bearer ${DEV_SECRET}`},
    });
    assertStatus(adminOk, 200);

    const unknownApi = await fetch(`${base}/api/v1/no-such-route`);
    assertStatus(unknownApi, 404);
    const unk = (await unknownApi.json()) as {code?: string};
    if (unk.code !== 'NOT_FOUND') throw new Error('unknown API should be NOT_FOUND');

    const spaRefresh = await fetch(`${base}/admin`, {headers: {Accept: 'text/html'}});
    assertStatus(spaRefresh, 200);

    console.log('HTTP SMOKE PASSED on port', PORT);
  } catch (err) {
    console.error('wrangler log tail:', logs.slice(-30).join(''));
    throw err;
  } finally {
    child.kill('SIGTERM');
    await sleep(1000);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

function assertStatus(res: Response, expected: number): void {
  if (res.status !== expected) {
    throw new Error(`Expected HTTP ${expected}, got ${res.status} for ${res.url}`);
  }
}

main().catch((err) => {
  console.error('HTTP smoke failed:', err);
  process.exit(1);
});