import {parseJdConfig} from '../config/jdConfig.ts';
import type {Env} from '../env.ts';
import {
  getJdSyncProgress,
  recordSyncRun,
  setJdSyncProgress,
  upsertSyncedOrders,
} from '../ledger/ledgerService.ts';
import type {JdUnionProvider} from '../providers/jdProvider.ts';
import type {NormalizedSyncedOrder} from '../providers/types.ts';
import {
  DEFAULT_LOOKBACK_MS,
  MAX_JD_API_REQUESTS_PER_RUN,
  MAX_WINDOW_MS,
  OVERLAP_MS,
} from './jdSyncConstants.ts';

export type SyncRunOutcome = 'completed' | 'partial' | 'failed';

export interface RequestBudget {
  remaining: number;
  used: number;
}

export interface WindowWorkItem {
  windowStartIso: string;
  windowEndIso: string;
  startPageIndex: number;
}

export interface WindowSyncResult {
  outcome: 'completed' | 'partial' | 'failed';
  orders: NormalizedSyncedOrder[];
  requestsUsed: number;
  nextPageIndex: number | null;
  errorMessage?: string;
}

export function createBudget(max = MAX_JD_API_REQUESTS_PER_RUN): RequestBudget {
  return {remaining: max, used: 0};
}

export function chunkTimeWindows(start: Date, end: Date): WindowWorkItem[] {
  const items: WindowWorkItem[] = [];
  let cursor = start.getTime();
  const endMs = end.getTime();
  while (cursor < endMs) {
    const chunkEnd = Math.min(cursor + MAX_WINDOW_MS, endMs);
    items.push({
      windowStartIso: new Date(cursor).toISOString(),
      windowEndIso: new Date(chunkEnd).toISOString(),
      startPageIndex: 1,
    });
    cursor = chunkEnd;
  }
  return items;
}

export function buildAutoSyncQueue(
  progress: Awaited<ReturnType<typeof getJdSyncProgress>>,
  now: Date
): WindowWorkItem[] {
  const queue: WindowWorkItem[] = [];

  if (progress.pending) {
    queue.push({
      windowStartIso: progress.pending.windowStartIso,
      windowEndIso: progress.pending.windowEndIso,
      startPageIndex: progress.pending.nextPageIndex,
    });
    return queue;
  }

  let start: Date;
  if (isMeaningfulCursor(progress.cursorEndIso)) {
    start = new Date(new Date(progress.cursorEndIso!).getTime() - OVERLAP_MS);
  } else {
    start = new Date(now.getTime() - DEFAULT_LOOKBACK_MS);
  }

  return chunkTimeWindows(start, now);
}

export function buildManualSyncQueue(windowHours: number, now: Date): WindowWorkItem[] {
  const start = new Date(now.getTime() - windowHours * 3600_000);
  return chunkTimeWindows(start, now);
}

/**
 * Sync one time window with pagination, respecting API request budget.
 */
export async function syncJdWindowWithBudget(
  jd: JdUnionProvider,
  item: WindowWorkItem,
  budget: RequestBudget
): Promise<WindowSyncResult> {
  const pageResult = await jd.fetchOrderWindowPages(
    item.windowStartIso,
    item.windowEndIso,
    item.startPageIndex,
    budget.remaining
  );

  budget.used += pageResult.requestsUsed;
  budget.remaining -= pageResult.requestsUsed;

  if (pageResult.outcome === 'failed') {
    return {
      outcome: 'failed',
      orders: [],
      requestsUsed: pageResult.requestsUsed,
      nextPageIndex: null,
      errorMessage: pageResult.errorMessage,
    };
  }

  if (pageResult.outcome === 'partial') {
    return {
      outcome: 'partial',
      orders: pageResult.orders,
      requestsUsed: pageResult.requestsUsed,
      nextPageIndex: pageResult.nextPageIndex,
    };
  }

  return {
    outcome: 'completed',
    orders: pageResult.orders,
    requestsUsed: pageResult.requestsUsed,
    nextPageIndex: null,
  };
}

const CURSOR_EPOCH = '1970-01-01T00:00:00.000Z';

export function isMeaningfulCursor(cursorEndIso: string | null): boolean {
  return Boolean(cursorEndIso && cursorEndIso !== CURSOR_EPOCH);
}

export interface RunJdSyncOptions {
  mode: 'cron' | 'manual';
  /** Manual only: hours to look back from now */
  windowHours?: number;
  /** When false (manual default), auto cursor & pending state are read-only */
  updateAutoProgress: boolean;
  /** Cron writes per-window sync_state; manual typically uses one summary row */
  recordPerWindow?: boolean;
  budget?: RequestBudget;
}

export interface RunJdSyncResult {
  outcome: SyncRunOutcome;
  message: string;
  apiRequestsUsed: number;
  windowsCompleted: number;
  totalFetched: number;
  totalUpserted: number;
  totalAdjusted: number;
}

export async function runJdBoundedSync(
  env: Env,
  jd: JdUnionProvider,
  options: RunJdSyncOptions
): Promise<RunJdSyncResult> {
  const budget = options.budget ?? createBudget();
  const now = new Date();
  const recordPerWindow = options.recordPerWindow ?? options.mode === 'cron';

  const progress = options.updateAutoProgress
    ? await getJdSyncProgress('jd')
    : {cursorEndIso: null, pending: null};

  const queue =
    options.mode === 'manual'
      ? buildManualSyncQueue(options.windowHours ?? 24, now)
      : buildAutoSyncQueue(progress, now);

  let outcome: SyncRunOutcome = 'completed';
  let windowsCompleted = 0;
  let totalFetched = 0;
  let totalUpserted = 0;
  let totalAdjusted = 0;
  let lastCompletedCursor: string | null = options.updateAutoProgress
    ? progress.cursorEndIso
    : null;
  let queueIndex = 0;

  for (; queueIndex < queue.length; queueIndex++) {
    if (budget.remaining <= 0) {
      outcome = 'partial';
      break;
    }

    const item = queue[queueIndex]!;
    const windowResult = await syncJdWindowWithBudget(jd, item, budget);

    if (windowResult.outcome === 'failed') {
      if (recordPerWindow) {
        await recordSyncRun({
          providerId: 'jd',
          source: 'provider_api',
          windowStart: item.windowStartIso,
          windowEnd: item.windowEndIso,
          watermark: null,
          status: 'failed',
          fetchedCount: 0,
          upsertedCount: 0,
          adjustedCount: 0,
          errorMessage: windowResult.errorMessage ?? '京东窗口同步失败',
        });
      }
      return {
        outcome: 'failed',
        message: windowResult.errorMessage ?? '京东窗口同步失败',
        apiRequestsUsed: budget.used,
        windowsCompleted,
        totalFetched,
        totalUpserted,
        totalAdjusted,
      };
    }

    const stats = await upsertSyncedOrders('jd', windowResult.orders);
    totalFetched += windowResult.orders.length;
    totalUpserted += stats.upsertedCount;
    totalAdjusted += stats.adjustedCount;

    if (windowResult.outcome === 'partial') {
      if (recordPerWindow) {
        await recordSyncRun({
          providerId: 'jd',
          source: 'provider_api',
          windowStart: item.windowStartIso,
          windowEnd: item.windowEndIso,
          watermark: null,
          status: 'partial',
          fetchedCount: windowResult.orders.length,
          upsertedCount: stats.upsertedCount,
          adjustedCount: stats.adjustedCount,
          errorMessage: `窗口未完整拉取，下次从第 ${windowResult.nextPageIndex} 页续传（已用 ${budget.used} 次 API）`,
        });
      }

      if (options.updateAutoProgress && windowResult.nextPageIndex) {
        await setJdSyncProgress('jd', {
          cursorEndIso: lastCompletedCursor,
          pending: {
            windowStartIso: item.windowStartIso,
            windowEndIso: item.windowEndIso,
            nextPageIndex: windowResult.nextPageIndex,
          },
        });
      }

      return {
        outcome: 'partial',
        message: `部分完成：窗口 ${item.windowStartIso}～${item.windowEndIso} 分页未完成，已持久化续传点。`,
        apiRequestsUsed: budget.used,
        windowsCompleted,
        totalFetched,
        totalUpserted,
        totalAdjusted,
      };
    }

    windowsCompleted += 1;
    if (recordPerWindow) {
      await recordSyncRun({
        providerId: 'jd',
        source: 'provider_api',
        windowStart: item.windowStartIso,
        windowEnd: item.windowEndIso,
        watermark: item.windowEndIso,
        status: 'success',
        fetchedCount: windowResult.orders.length,
        upsertedCount: stats.upsertedCount,
        adjustedCount: stats.adjustedCount,
        errorMessage: null,
      });
    }

    if (options.updateAutoProgress) {
      lastCompletedCursor = item.windowEndIso;
      await setJdSyncProgress('jd', {
        cursorEndIso: item.windowEndIso,
        pending: null,
      });
    }

    if (budget.remaining <= 0 && queueIndex < queue.length - 1) {
      outcome = 'partial';
      break;
    }
  }

  if (outcome === 'partial' && queueIndex < queue.length - 1) {
    return {
      outcome: 'partial',
      message: `部分完成：已同步 ${windowsCompleted} 个时间窗口，API 预算已用尽，下次 Cron 继续后续窗口。`,
      apiRequestsUsed: budget.used,
      windowsCompleted,
      totalFetched,
      totalUpserted,
      totalAdjusted,
    };
  }

  return {
    outcome: 'completed',
    message: `同步完成：${windowsCompleted} 个窗口，拉取 ${totalFetched} 条，新增 ${totalUpserted} 条，调账 ${totalAdjusted} 条。`,
    apiRequestsUsed: budget.used,
    windowsCompleted,
    totalFetched,
    totalUpserted,
    totalAdjusted,
  };
}

export function isJdConfiguredEarly(env: Env): boolean {
  const cfg = parseJdConfig(env.JD_CONFIG);
  return Boolean(cfg?.appKey && cfg?.appSecret && cfg?.siteId);
}