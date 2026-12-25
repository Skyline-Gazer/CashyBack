import {parseJdConfig} from '../config/jdConfig.ts';
import type {Env} from '../env.ts';
import {
  getJdSyncProgress,
  recordSyncRun,
  setJdSyncProgress,
  upsertSyncedOrders,
} from '../ledger/ledgerService.ts';
import type {JdUnionProvider} from '../providers/jdProvider.ts';
import {
  DEFAULT_LOOKBACK_MS,
  JD_PAGE_SIZE,
  MAX_JD_API_REQUESTS_PER_RUN,
  MAX_ORDER_ROWS_UPSERT_PER_RUN,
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

export interface OrderUpsertBudget {
  remaining: number;
}

export function createOrderUpsertBudget(
  max = MAX_ORDER_ROWS_UPSERT_PER_RUN
): OrderUpsertBudget {
  return {remaining: max};
}

export interface WindowSyncResult {
  outcome: 'completed' | 'partial' | 'failed';
  fetchedCount: number;
  upsertedCount: number;
  adjustedCount: number;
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
  return chunkTimeWindows(start, now).reverse();
}

function mayFetchNextPage(orderBudget: OrderUpsertBudget): boolean {
  if (orderBudget.remaining <= 0) return false;
  if (orderBudget.remaining >= JD_PAGE_SIZE) return true;
  return orderBudget.remaining > 0;
}

/**
 * Sync one time window: one JD API page at a time, upsert full pages only.
 */
export async function syncJdWindowWithBudget(
  jd: JdUnionProvider,
  item: WindowWorkItem,
  budget: RequestBudget,
  orderBudget: OrderUpsertBudget
): Promise<WindowSyncResult> {
  let pageIndex = item.startPageIndex;
  let fetchedCount = 0;
  let upsertedCount = 0;
  let adjustedCount = 0;
  let requestsUsed = 0;

  while (true) {
    if (budget.remaining <= 0) {
      return {
        outcome: 'partial',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: pageIndex,
        errorMessage: 'API 请求预算已用尽',
      };
    }
    if (!mayFetchNextPage(orderBudget)) {
      return {
        outcome: 'partial',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: pageIndex,
        errorMessage: '订单写入预算已用尽',
      };
    }

    const pageResult = await jd.fetchOrderWindowPages(
      item.windowStartIso,
      item.windowEndIso,
      pageIndex,
      1
    );
    requestsUsed += pageResult.requestsUsed;
    budget.used += pageResult.requestsUsed;
    budget.remaining -= pageResult.requestsUsed;

    if (pageResult.outcome === 'failed') {
      return {
        outcome: 'failed',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: null,
        errorMessage: pageResult.errorMessage,
      };
    }

    const pageOrders = pageResult.orders;
    if (pageOrders.length > orderBudget.remaining) {
      return {
        outcome: 'partial',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: pageIndex,
        errorMessage: `本页 ${pageOrders.length} 条超出剩余写入预算 ${orderBudget.remaining}，下次从第 ${pageIndex} 页重试`,
      };
    }

    if (pageOrders.length > 0) {
      const stats = await upsertSyncedOrders('jd', pageOrders);
      orderBudget.remaining -= pageOrders.length;
      fetchedCount += pageOrders.length;
      upsertedCount += stats.upsertedCount;
      adjustedCount += stats.adjustedCount;
    }

    if (pageResult.outcome === 'completed') {
      return {
        outcome: 'completed',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: null,
      };
    }

    const nextPage = pageResult.nextPageIndex;
    if (nextPage == null) {
      return {
        outcome: 'partial',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: pageIndex,
        errorMessage: '分页状态异常',
      };
    }
    pageIndex = nextPage;

    if (!mayFetchNextPage(orderBudget)) {
      return {
        outcome: 'partial',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: pageIndex,
        errorMessage: '订单写入预算已用尽',
      };
    }
    if (budget.remaining <= 0) {
      return {
        outcome: 'partial',
        fetchedCount,
        upsertedCount,
        adjustedCount,
        requestsUsed,
        nextPageIndex: pageIndex,
        errorMessage: 'API 请求预算已用尽',
      };
    }
  }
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

export interface ManualSyncCoverage {
  requestedStartIso: string;
  requestedEndIso: string;
  coveredNewestEndIso: string | null;
  coveredOldestStartIso: string | null;
  remainingOlderFromIso: string | null;
}

export interface RunJdSyncResult {
  outcome: SyncRunOutcome;
  message: string;
  apiRequestsUsed: number;
  windowsCompleted: number;
  totalFetched: number;
  totalUpserted: number;
  totalAdjusted: number;
  manualCoverage?: ManualSyncCoverage;
  continuationHint?: string;
}

function buildManualCoverage(
  windowHours: number,
  now: Date,
  queue: WindowWorkItem[],
  windowsCompleted: number,
  nextQueueIndex: number
): ManualSyncCoverage {
  const requestedStartIso = new Date(now.getTime() - windowHours * 3600_000).toISOString();
  const requestedEndIso = now.toISOString();
  if (windowsCompleted === 0) {
    const pending = queue[nextQueueIndex];
    return {
      requestedStartIso,
      requestedEndIso,
      coveredNewestEndIso: null,
      coveredOldestStartIso: null,
      remainingOlderFromIso: pending?.windowStartIso ?? requestedStartIso,
    };
  }
  const newestWindow = queue[0]!;
  const oldestCompleted = queue[windowsCompleted - 1]!;
  const remaining =
    nextQueueIndex < queue.length ? queue[nextQueueIndex]!.windowStartIso : null;
  return {
    requestedStartIso,
    requestedEndIso,
    coveredNewestEndIso: newestWindow.windowEndIso,
    coveredOldestStartIso: oldestCompleted.windowStartIso,
    remainingOlderFromIso: remaining,
  };
}

function manualContinuationHint(
  coverage: ManualSyncCoverage,
  outcome: SyncRunOutcome
): string | undefined {
  if (outcome !== 'partial') return undefined;
  if (coverage.remainingOlderFromIso) {
    return (
      '本次 API 预算已用尽。请再次点击「同步订单」续查最近 24 小时；' +
      '更早历史由定时任务从游标向后补全，手动同步不会改动自动游标。'
    );
  }
  return '当前时间窗口分页未完成。请稍后再次点击「同步订单」重试最近 24 小时。';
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

  const manualWindowHours = options.windowHours ?? 24;
  const queue =
    options.mode === 'manual'
      ? buildManualSyncQueue(manualWindowHours, now)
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
  const orderBudget = createOrderUpsertBudget();

  const attachManualMeta = (
    base: RunJdSyncResult,
    partialIndex: number
  ): RunJdSyncResult => {
    if (options.mode !== 'manual') return base;
    const coverage = buildManualCoverage(
      manualWindowHours,
      now,
      queue,
      windowsCompleted,
      partialIndex
    );
    const continuationHint = manualContinuationHint(coverage, base.outcome);
    return {...base, manualCoverage: coverage, continuationHint};
  };

  for (; queueIndex < queue.length; queueIndex++) {
    if (budget.remaining <= 0) {
      outcome = 'partial';
      break;
    }
    if (orderBudget.remaining <= 0) {
      outcome = 'partial';
      break;
    }

    const item = queue[queueIndex]!;
    const windowResult = await syncJdWindowWithBudget(jd, item, budget, orderBudget);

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
      return attachManualMeta(
        {
          outcome: 'failed',
          message: windowResult.errorMessage ?? '京东窗口同步失败',
          apiRequestsUsed: budget.used,
          windowsCompleted,
          totalFetched,
          totalUpserted,
          totalAdjusted,
        },
        queueIndex
      );
    }

    totalFetched += windowResult.fetchedCount;
    totalUpserted += windowResult.upsertedCount;
    totalAdjusted += windowResult.adjustedCount;

    if (windowResult.outcome === 'partial') {
      if (recordPerWindow) {
        await recordSyncRun({
          providerId: 'jd',
          source: 'provider_api',
          windowStart: item.windowStartIso,
          windowEnd: item.windowEndIso,
          watermark: null,
          status: 'partial',
          fetchedCount: windowResult.fetchedCount,
          upsertedCount: windowResult.upsertedCount,
          adjustedCount: windowResult.adjustedCount,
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

      const manualPartialMsg = options.updateAutoProgress
        ? `部分完成：窗口 ${item.windowStartIso}～${item.windowEndIso} 分页未完成，已持久化续传点。`
        : `部分完成：最新时段 ${item.windowStartIso}～${item.windowEndIso} 分页未完成（手动同步不保存断点，请稍后重试）。`;

      return attachManualMeta(
        {
          outcome: 'partial',
          message: manualPartialMsg,
          apiRequestsUsed: budget.used,
          windowsCompleted,
          totalFetched,
          totalUpserted,
          totalAdjusted,
        },
        queueIndex
      );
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
        fetchedCount: windowResult.fetchedCount,
        upsertedCount: windowResult.upsertedCount,
        adjustedCount: windowResult.adjustedCount,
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
    if (orderBudget.remaining <= 0 && queueIndex < queue.length - 1) {
      outcome = 'partial';
      break;
    }
  }

  if (outcome === 'partial' && queueIndex < queue.length) {
    const cronMsg = `部分完成：已同步 ${windowsCompleted} 个时间窗口，API 预算已用尽，下次 Cron 继续后续窗口。`;
    const manualMsg =
      windowsCompleted > 0
        ? `部分完成：已覆盖最近 ${windowsCompleted} 个小时段（从新到旧），更早时段未查完。`
        : '部分完成：API 预算已用尽，未能拉取订单。';
    return attachManualMeta(
      {
        outcome: 'partial',
        message: options.mode === 'manual' ? manualMsg : cronMsg,
        apiRequestsUsed: budget.used,
        windowsCompleted,
        totalFetched,
        totalUpserted,
        totalAdjusted,
      },
      queueIndex
    );
  }

  return attachManualMeta(
    {
      outcome: 'completed',
      message: `同步完成：${windowsCompleted} 个窗口，拉取 ${totalFetched} 条，新增 ${totalUpserted} 条，调账 ${totalAdjusted} 条。`,
      apiRequestsUsed: budget.used,
      windowsCompleted,
      totalFetched,
      totalUpserted,
      totalAdjusted,
    },
    queue.length
  );
}

export function isJdConfiguredEarly(env: Env): boolean {
  const cfg = parseJdConfig(env.JD_CONFIG);
  return Boolean(cfg?.appKey && cfg?.appSecret && cfg?.siteId);
}