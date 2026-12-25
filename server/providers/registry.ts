import type {
  AdminProviderStatusDTO,
  PlatformId,
  PublicProviderInfo,
} from '../../src/shared/contracts.ts';
import type {Env} from '../env.ts';
import {getDb} from '../db/context.ts';
import {JdUnionProvider} from './jdProvider.ts';
import {pddPlannedProvider, taobaoPlannedProvider} from './plannedProviders.ts';
import {SandboxContractProvider} from './sandboxProvider.ts';
import type {AffiliateProvider} from './types.ts';

const REPO_URL = 'https://github.com/Skyline-Gazer/CashyBack';

export function createProviders(env: Env): AffiliateProvider[] {
  const sandboxEnabled = (env.SANDBOX_ENABLED ?? 'true').toLowerCase() !== 'false';
  const list: AffiliateProvider[] = [new JdUnionProvider(env)];
  if (sandboxEnabled) {
    list.push(new SandboxContractProvider());
  }
  list.push(taobaoPlannedProvider, pddPlannedProvider);
  return list;
}

export class ProviderRegistry {
  private readonly providers: AffiliateProvider[];
  private readonly providerMap: Map<PlatformId, AffiliateProvider>;

  constructor(env: Env) {
    this.providers = createProviders(env);
    this.providerMap = new Map(this.providers.map((p) => [p.id, p]));
  }

  list(): AffiliateProvider[] {
    return this.providers;
  }

  getById(id: PlatformId): AffiliateProvider | undefined {
    return this.providerMap.get(id);
  }

  detectForUrl(urlStr: string): AffiliateProvider | null {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      return null;
    }
    for (const provider of this.providers) {
      if (provider.detect(parsed)) {
        return provider;
      }
    }
    return null;
  }

  getPublicInfo(): PublicProviderInfo[] {
    return this.providers.map((p) => ({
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

  async getAdminStatus(): Promise<AdminProviderStatusDTO[]> {
    const db = getDb();

    const convCounts = new Map<string, number>();
    const convRows = await db
      .prepare('SELECT platform, COUNT(*) AS cnt FROM conversions GROUP BY platform')
      .all<{platform: string; cnt: number}>();
    for (const row of convRows.results) {
      convCounts.set(row.platform, row.cnt);
    }

    const orderCounts = new Map<string, number>();
    const orderRows = await db
      .prepare('SELECT provider_id, COUNT(*) AS cnt FROM orders GROUP BY provider_id')
      .all<{provider_id: string; cnt: number}>();
    for (const row of orderRows.results) {
      orderCounts.set(row.provider_id, row.cnt);
    }

    const metaRows = new Map<string, {last_probe_at: string | null}>();
    const metaList = await db
      .prepare('SELECT id, last_probe_at FROM providers')
      .all<{id: string; last_probe_at: string | null}>();
    for (const row of metaList.results) {
      metaRows.set(row.id, row);
    }

    const lastSyncStmt = db.prepare(`
      SELECT status, created_at FROM sync_state
      WHERE provider_id = ?
      ORDER BY id DESC LIMIT 1
    `);

    const result: AdminProviderStatusDTO[] = [];
    for (const p of this.providers) {
      const syncRow = await lastSyncStmt
        .bind(p.id)
        .first<{status: string; created_at: string}>();
      const meta = metaRows.get(p.id);
      result.push({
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
      });
    }
    return result;
  }
}

export {REPO_URL};