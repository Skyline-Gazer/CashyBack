import type {PlatformId} from '../../src/shared/contracts.ts';
import type {Env} from '../env.ts';
import {
  recordSyncRun,
  setSyncCursor,
  upsertSyncedOrders,
  getSyncCursor,
} from '../ledger/ledgerService.ts';
import {createProviders} from '../providers/registry.ts';
import {bindWorkerContext} from '../db/context.ts';
import {ensureSchemaAndSeed} from '../db/database.ts';

const OVERLAP_MS = 15 * 60 * 1000;
const MAX_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_LOOKBACK_MS = 72 * 60 * 60 * 1000;

function chunkWindows(start: Date, end: Date): Array<{start: Date; end: Date}> {
  const chunks: Array<{start: Date; end: Date}> = [];
  let cursor = start.getTime();
  const endMs = end.getTime();
  while (cursor < endMs) {
    const chunkEnd = Math.min(cursor + MAX_WINDOW_MS, endMs);
    chunks.push({start: new Date(cursor), end: new Date(chunkEnd)});
    cursor = chunkEnd;
  }
  return chunks;
}

export async function runJdScheduledSync(env: Env): Promise<void> {
  bindWorkerContext(env);
  await ensureSchemaAndSeed();

  const providers = createProviders(env);
  const jd = providers.find((p) => p.id === 'jd');
  if (!jd || !jd.isConfigured()) {
    return;
  }

  const now = new Date();
  const storedCursor = await getSyncCursor('jd');
  let windowStart: Date;
  if (storedCursor) {
    windowStart = new Date(new Date(storedCursor).getTime() - OVERLAP_MS);
  } else {
    windowStart = new Date(now.getTime() - DEFAULT_LOOKBACK_MS);
  }
  const windowEnd = now;

  const chunks = chunkWindows(windowStart, windowEnd);
  let totalFetched = 0;
  let totalUpserted = 0;
  let totalAdjusted = 0;
  let lastSuccessEnd: string | null = null;

  for (const chunk of chunks) {
    const syncResult = await jd.syncOrders(chunk.start.toISOString(), chunk.end.toISOString());
    if (syncResult.status !== 'success') {
      await recordSyncRun({
        providerId: 'jd',
        source: syncResult.source,
        windowStart: chunk.start.toISOString(),
        windowEnd: chunk.end.toISOString(),
        watermark: null,
        status: syncResult.status === 'blocked' ? 'blocked' : 'failed',
        fetchedCount: 0,
        upsertedCount: 0,
        adjustedCount: 0,
        errorMessage: syncResult.errorMessage ?? 'cron sync failed',
      });
      return;
    }

    const stats = await upsertSyncedOrders('jd', syncResult.orders);
    totalFetched += syncResult.orders.length;
    totalUpserted += stats.upsertedCount;
    totalAdjusted += stats.adjustedCount;
    lastSuccessEnd = chunk.end.toISOString();

    await recordSyncRun({
      providerId: 'jd',
      source: syncResult.source,
      windowStart: chunk.start.toISOString(),
      windowEnd: chunk.end.toISOString(),
      watermark: syncResult.watermark,
      status: 'success',
      fetchedCount: syncResult.orders.length,
      upsertedCount: stats.upsertedCount,
      adjustedCount: stats.adjustedCount,
      errorMessage: null,
    });
  }

  if (lastSuccessEnd) {
    await setSyncCursor('jd', lastSuccessEnd);
  }

  void totalFetched;
  void totalUpserted;
  void totalAdjusted;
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

  if (syncResult.status === 'success' && provider.id === 'jd') {
    await setSyncCursor('jd', end.toISOString());
  }

  return {
    ok: syncResult.status === 'success',
    message:
      syncResult.status === 'success'
        ? `同步完成：拉取 ${syncResult.orders.length} 条，新增 ${upsertedCount} 条，调账/状态更新 ${adjustedCount} 条（幂等去重）。`
        : syncResult.errorMessage || '同步未能完成。',
    sync: stateRecord,
  };
}