import type {
  AdminProviderStatusDTO,
  PlatformId,
  PublicProviderInfo,
} from '../../src/shared/contracts.ts';
import {getDb} from '../db/database.ts';
import {JdUnionProvider} from './jdProvider.ts';
import {pddPlannedProvider, taobaoPlannedProvider} from './plannedProviders.ts';
import {SandboxContractProvider} from './sandboxProvider.ts';
import type {AffiliateProvider} from './types.ts';

const providers: AffiliateProvider[] = [
  new JdUnionProvider(),
  new SandboxContractProvider(),
  taobaoPlannedProvider,
  pddPlannedProvider,
];

const providerMap = new Map<PlatformId, AffiliateProvider>(
  providers.map((p) => [p.id, p])
);

export function listProviders(): AffiliateProvider[] {
  return providers;
}

export function getProviderById(id: PlatformId): AffiliateProvider | undefined {
  return providerMap.get(id);
}

export function detectProviderForUrl(urlStr: string): AffiliateProvider | null {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return null;
  }
  for (const provider of providers) {
    if (provider.detect(parsed)) {
      return provider;
    }
  }
  return null;
}

export function getPublicProvidersInfo(): PublicProviderInfo[] {
  return providers.map((p) => ({
    id: p.id,
    name: p.name,
    tier: p.tier,
    enabled: p.enabled,
    configured: p.isConfigured(),
    verificationState: p.getVerificationState(),
    dataOrigin: p.dataOrigin,
    capabilities: p.capabilities,
    supportedDomains: p.supportedDomains,
    note: p.note,
  }));
}

export function getAdminProvidersStatus(): AdminProviderStatusDTO[] {
  const db = getDb();

  const convCounts = new Map<string, number>();
  for (const row of db
    .prepare('SELECT platform, COUNT(*) AS cnt FROM conversions GROUP BY platform')
    .all() as Array<{platform: string; cnt: number}>) {
    convCounts.set(row.platform, row.cnt);
  }

  const orderCounts = new Map<string, number>();
  for (const row of db
    .prepare('SELECT provider_id, COUNT(*) AS cnt FROM orders GROUP BY provider_id')
    .all() as Array<{provider_id: string; cnt: number}>) {
    orderCounts.set(row.provider_id, row.cnt);
  }

  const metaRows = new Map<string, {last_probe_at: string | null}>();
  for (const row of db
    .prepare('SELECT id, last_probe_at FROM providers')
    .all() as Array<{id: string; last_probe_at: string | null}>) {
    metaRows.set(row.id, row);
  }

  const lastSyncStmt = db.prepare(`
    SELECT status, created_at FROM sync_state
    WHERE provider_id = ?
    ORDER BY id DESC LIMIT 1
  `);

  return providers.map((p) => {
    const syncRow = lastSyncStmt.get(p.id) as {status: string; created_at: string} | undefined;
    const meta = metaRows.get(p.id);
    return {
      id: p.id,
      name: p.name,
      tier: p.tier,
      enabled: p.enabled,
      configured: p.isConfigured(),
      verificationState: p.getVerificationState(),
      dataOrigin: p.dataOrigin,
      capabilities: p.capabilities,
      supportedDomains: p.supportedDomains,
      note: p.note,
      credentialSummary: p.getCredentialSummary(),
      lastProbeAt: meta?.last_probe_at ?? null,
      lastSyncAt: syncRow?.created_at ?? null,
      lastSyncStatus: syncRow?.status ?? null,
      conversionCount: convCounts.get(p.id) ?? 0,
      orderCount: orderCounts.get(p.id) ?? 0,
    };
  });
}
