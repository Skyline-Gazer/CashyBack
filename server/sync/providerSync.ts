import type {PlatformId} from '../../src/shared/contracts.ts';
import type {Env} from '../env.ts';
import {bindWorkerContext} from '../db/context.ts';
import {ensureSchemaAndSeed} from '../db/database.ts';
import {recordSyncRun, upsertSyncedOrders} from '../ledger/ledgerService.ts';
import {JdUnionProvider} from '../providers/jdProvider.ts';
import {createProviders} from '../providers/registry.ts';
import {isJdConfiguredEarly, runJdBoundedSync} from './jdBoundedSync.ts';

export async function runJdScheduledSync(env: Env): Promise<void> {
  if (!isJdConfiguredEarly(env)) {
    return;
  }

  bindWorkerContext(env);
  await ensureSchemaAndSeed();

  const jd = new JdUnionProvider(env);
  await runJdBoundedSync(env, jd, {
    mode: 'cron',
    updateAutoProgress: true,
  });
}

export async function runManualProviderSync(
  env: Env,
  providerId: PlatformId,
  windowHours: number
): Promise<{
  ok: boolean;
  message: string;
  sync: Awaited<ReturnType<typeof recordSyncRun>>;
}> {
  bindWorkerContext(env);
  await ensureSchemaAndSeed();

  if (providerId === 'jd') {
    const jd = new JdUnionProvider(env);
    if (!jd.isConfigured()) {
      const stateRecord = await recordSyncRun({
        providerId: 'jd',
        source: 'provider_api',
        windowStart: new Date().toISOString(),
        windowEnd: new Date().toISOString(),
        watermark: null,
        status: 'blocked',
        fetchedCount: 0,
        upsertedCount: 0,
        adjustedCount: 0,
        errorMessage: 'BLOCKED: 未配置 JD_CONFIG',
      });
      return {ok: false, message: stateRecord.errorMessage ?? '未配置京东凭证', sync: stateRecord};
    }

    const result = await runJdBoundedSync(env, jd, {
      mode: 'manual',
      windowHours,
      updateAutoProgress: false,
      recordPerWindow: false,
    });

    const lastRun = await recordSyncRun({
      providerId: 'jd',
      source: 'provider_api',
      windowStart: new Date(Date.now() - windowHours * 3600_000).toISOString(),
      windowEnd: new Date().toISOString(),
      watermark: result.outcome === 'completed' ? new Date().toISOString() : null,
      status: result.outcome === 'completed' ? 'success' : result.outcome === 'partial' ? 'partial' : 'failed',
      fetchedCount: result.totalFetched,
      upsertedCount: result.totalUpserted,
      adjustedCount: result.totalAdjusted,
      errorMessage: result.outcome === 'failed' ? result.message : null,
    });

    return {
      ok: result.outcome === 'completed' || result.outcome === 'partial',
      message: `${result.message}（手动同步未修改自动游标；API ${result.apiRequestsUsed} 次）`,
      sync: lastRun,
    };
  }

  const providers = createProviders(env);
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) {
    throw new Error('Provider not found');
  }

  const end = new Date();
  const start = new Date(end.getTime() - windowHours * 3600_000);
  const syncResult = await provider.syncOrders(start.toISOString(), end.toISOString());

  let upsertedCount = 0;
  let adjustedCount = 0;
  if (syncResult.status === 'success' && syncResult.orders.length > 0) {
    const stats = await upsertSyncedOrders(provider.id, syncResult.orders);
    upsertedCount = stats.upsertedCount;
    adjustedCount = stats.adjustedCount;
  }

  const stateRecord = await recordSyncRun({
    providerId: provider.id,
    source: syncResult.source,
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    watermark: syncResult.watermark,
    status: syncResult.status,
    fetchedCount: syncResult.orders.length,
    upsertedCount,
    adjustedCount,
    errorMessage: syncResult.errorMessage ?? null,
  });

  return {
    ok: syncResult.status === 'success',
    message:
      syncResult.status === 'success'
        ? `同步完成：拉取 ${syncResult.orders.length} 条，新增 ${upsertedCount} 条，调账/状态更新 ${adjustedCount} 条（幂等去重）。`
        : syncResult.errorMessage || '同步未能完成。',
    sync: stateRecord,
  };
}