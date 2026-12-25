import assert from 'node:assert/strict';
import {bindWorkerContext} from '../server/db/context.ts';
import {ensureSchemaAndSeed} from '../server/db/database.ts';
import {getJdSyncProgress, upsertSyncedOrders} from '../server/ledger/ledgerService.ts';
import {getDb} from '../server/db/context.ts';
import {JdUnionProvider} from '../server/providers/jdProvider.ts';
import {
  buildAutoSyncQueue,
  buildManualSyncQueue,
  chunkTimeWindows,
  createBudget,
  createOrderUpsertBudget,
  runJdBoundedSync,
  syncJdWindowWithBudget,
} from '../server/sync/jdBoundedSync.ts';
import {
  DEFAULT_LOOKBACK_MS,
  JD_PAGE_SIZE,
  MAX_JD_API_REQUESTS_PER_RUN,
  MAX_ORDER_ROWS_UPSERT_PER_RUN,
} from '../server/sync/jdSyncConstants.ts';
import type {Env} from '../server/env.ts';
import {bootstrapTestD1} from './test-d1-bootstrap.ts';
import type {NormalizedSyncedOrder} from '../server/providers/types.ts';

function mockOrder(line: string): NormalizedSyncedOrder {
  return {
    providerOrderId: `O-${line}`,
    providerOrderLineId: line,
    source: 'provider_api',
    itemTitle: `Item ${line}`,
    skuId: '1',
    rawStatus: 'jd_validCode_16',
    normalizedStatus: 'estimated',
    paidAmountMinor: 10000,
    estimatedCommissionMinor: 100,
    settledCommissionMinor: 0,
    currency: 'CNY',
    scale: 100,
    orderedAt: '2026-11-27T00:00:00.000Z',
    settledAt: null,
    rawSummary: {},
  };
}

export async function runSyncBudgetTests(envIn?: Env) {
  const env = envIn ?? (await bootstrapTestD1());
  bindWorkerContext(env);
  await ensureSchemaAndSeed();

  const base = new Date('2026-12-25T12:00:00.000Z');
  const windows72 = chunkTimeWindows(
    new Date(base.getTime() - DEFAULT_LOOKBACK_MS),
    base
  );
  assert.equal(windows72.length, 72);

  // --- 72h backfill respects 30 API budget per run ---
  const jd1 = new JdUnionProvider(env);
  let apiCalls = 0;
  jd1.setOrderPageFetcherForTests(async () => {
    apiCalls += 1;
    return {ok: true, orders: [], hasMore: false};
  });

  await getDb().prepare('DELETE FROM provider_sync_cursor WHERE provider_id = ?').bind('jd').run();

  const run1 = await runJdBoundedSync(env, jd1, {
    mode: 'cron',
    updateAutoProgress: true,
    budget: createBudget(MAX_JD_API_REQUESTS_PER_RUN),
  });

  assert.equal(apiCalls, MAX_JD_API_REQUESTS_PER_RUN);
  assert.equal(run1.outcome, 'partial');
  assert.equal(run1.windowsCompleted, 30);

  const after1 = await getJdSyncProgress('jd');
  assert.ok(after1.cursorEndIso);

  // --- Second run continues (not full 72 again) ---
  const jd2 = new JdUnionProvider(env);
  let apiCalls2 = 0;
  jd2.setOrderPageFetcherForTests(async () => {
    apiCalls2 += 1;
    return {ok: true, orders: [], hasMore: false};
  });

  const run2 = await runJdBoundedSync(env, jd2, {
    mode: 'cron',
    updateAutoProgress: true,
    budget: createBudget(MAX_JD_API_REQUESTS_PER_RUN),
  });
  assert.equal(apiCalls2, MAX_JD_API_REQUESTS_PER_RUN);
  assert.equal(run2.outcome, 'partial');

  // --- Pagination >20 pages => partial, not silent success ---
  const jdPages = new JdUnionProvider(env);
  jdPages.setOrderPageFetcherForTests(async (_s, _e, pageIndex) => {
    return {
      ok: true,
      orders: [mockOrder(`P${pageIndex}`)],
      hasMore: true,
    };
  });

  const pageRun = await jdPages.fetchOrderWindowPages(
    '2026-12-25T10:00:00.000Z',
    '2026-12-25T11:00:00.000Z',
    1,
    30
  );
  assert.equal(pageRun.outcome, 'partial');
  assert.equal(pageRun.requestsUsed, 30);
  assert.equal(pageRun.nextPageIndex, 31);
  assert.equal(pageRun.orders.length, 30);

  const syncRes = await jdPages.syncOrders(
    '2026-12-25T10:00:00.000Z',
    '2026-12-25T11:00:00.000Z'
  );
  assert.equal(syncRes.status, 'failed');
  assert.ok(syncRes.status === 'failed' && syncRes.errorMessage);

  // --- Mid-window resume after partial ---
  await getDb().prepare('DELETE FROM provider_sync_cursor WHERE provider_id = ?').bind('jd').run();
  await getDb()
    .prepare(
      `INSERT INTO provider_sync_cursor (provider_id, cursor_end_iso, updated_at, pending_window_start, pending_window_end, pending_next_page)
       VALUES ('jd', '1970-01-01T00:00:00.000Z', ?, ?, ?, ?)`
    )
    .bind(
      new Date().toISOString(),
      '2026-12-25T10:00:00.000Z',
      '2026-12-25T11:00:00.000Z',
      5
    )
    .run();

  const jdResume = new JdUnionProvider(env);
  let resumeCalls = 0;
  jdResume.setOrderPageFetcherForTests(async (_s, _e, pageIndex) => {
    resumeCalls += 1;
    return {
      ok: true,
      orders: [mockOrder(`R${pageIndex}`)],
      hasMore: pageIndex < 6,
    };
  });

  const budget = createBudget(10);
  const orderBudget = createOrderUpsertBudget();
  const item = {
    windowStartIso: '2026-12-25T10:00:00.000Z',
    windowEndIso: '2026-12-25T11:00:00.000Z',
    startPageIndex: 5,
  };
  const resumed = await syncJdWindowWithBudget(jdResume, item, budget, orderBudget);
  assert.equal(resumed.outcome, 'completed');
  assert.equal(resumeCalls, 2);
  assert.equal(resumed.fetchedCount, 2);

  // --- Manual sync does not move auto cursor ---
  const cursorBefore = '2026-12-24T06:00:00.000Z';
  await getDb()
    .prepare(
      `INSERT INTO provider_sync_cursor (provider_id, cursor_end_iso, updated_at, pending_window_start, pending_window_end, pending_next_page)
       VALUES ('jd', ?, ?, NULL, NULL, NULL)
       ON CONFLICT(provider_id) DO UPDATE SET cursor_end_iso = excluded.cursor_end_iso, pending_window_start = NULL, pending_window_end = NULL, pending_next_page = NULL`
    )
    .bind(cursorBefore, new Date().toISOString())
    .run();

  const jdManual = new JdUnionProvider(env);
  jdManual.setOrderPageFetcherForTests(async () => ({
    ok: true,
    orders: [mockOrder('M1')],
    hasMore: false,
  }));

  await runJdBoundedSync(env, jdManual, {
    mode: 'manual',
    windowHours: 2,
    updateAutoProgress: false,
    recordPerWindow: false,
  });
  const afterManual = await getJdSyncProgress('jd');
  assert.equal(afterManual.cursorEndIso, cursorBefore);

  // --- Manual queue is newest-first ---
  const manualQ = buildManualSyncQueue(3, base);
  assert.equal(manualQ.length, 3);
  assert.ok(manualQ[0]!.windowEndIso >= manualQ[1]!.windowEndIso);
  assert.ok(manualQ[1]!.windowEndIso >= manualQ[2]!.windowEndIso);

  // --- Manual sync under API budget still ingests latest-window orders ---
  await getDb().prepare('DELETE FROM orders WHERE provider_id = ?').bind('jd').run();
  const jdLatest = new JdUnionProvider(env);
  let manualApiCalls = 0;
  jdLatest.setOrderPageFetcherForTests(async () => {
    manualApiCalls += 1;
    if (manualApiCalls === 1) {
      return {ok: true, orders: [mockOrder('LATEST-1')], hasMore: false};
    }
    return {ok: true, orders: [], hasMore: false};
  });

  const manualRun = await runJdBoundedSync(env, jdLatest, {
    mode: 'manual',
    windowHours: 24,
    updateAutoProgress: false,
    recordPerWindow: false,
    budget: createBudget(5),
  });
  assert.equal(manualRun.outcome, 'partial');
  assert.ok(manualApiCalls >= 1 && manualApiCalls <= 5);
  const latestRow = await getDb()
    .prepare(
      `SELECT provider_order_line_id FROM orders WHERE provider_id = 'jd' AND provider_order_line_id = ?`
    )
    .bind('LATEST-1')
    .first();
  assert.ok(latestRow, '最新时间窗口订单应已入库');
  assert.ok(manualRun.manualCoverage?.coveredNewestEndIso);

  // --- Idempotent upsert ---
  const order = mockOrder('IDEM-1');
  const a = await upsertSyncedOrders('jd', [order]);
  const b = await upsertSyncedOrders('jd', [order]);
  assert.equal(a.upsertedCount, 1);
  assert.equal(b.upsertedCount, 0);
  assert.equal(b.adjustedCount, 0);

  const queue = buildAutoSyncQueue({cursorEndIso: cursorBefore, pending: null}, base);
  assert.ok(queue.length > 0 && queue.length < 72);

  assert.equal(MAX_ORDER_ROWS_UPSERT_PER_RUN % JD_PAGE_SIZE, 0);

  // --- 500 orders in one window: multi-run cron, no gaps or duplicate upserts ---
  const heavyWinStart = '2026-12-20T08:00:00.000Z';
  const heavyWinEnd = '2026-12-20T09:00:00.000Z';
  await getDb().prepare('DELETE FROM orders WHERE provider_id = ?').bind('jd').run();
  await getDb().prepare('DELETE FROM order_adjustments WHERE provider_id = ?').bind('jd').run();
  await getDb().prepare('DELETE FROM provider_sync_cursor WHERE provider_id = ?').bind('jd').run();
  await getDb()
    .prepare(
      `INSERT INTO provider_sync_cursor (
        provider_id, cursor_end_iso, updated_at,
        pending_window_start, pending_window_end, pending_next_page
      ) VALUES ('jd', '1970-01-01T00:00:00.000Z', ?, ?, ?, 1)`
    )
    .bind(new Date().toISOString(), heavyWinStart, heavyWinEnd)
    .run();

  const totalPages = 10;
  const makePage = (pageIndex: number) =>
    Array.from({length: JD_PAGE_SIZE}, (_, i) =>
      mockOrder(`H${pageIndex}-${i}`)
    );

  let runUpsertedSum = 0;
  for (let cronRun = 0; cronRun < 4; cronRun++) {
    const jdHeavy = new JdUnionProvider(env);
    jdHeavy.setOrderPageFetcherForTests(async (_s, _e, pageIndex) => ({
      ok: true as const,
      orders: makePage(pageIndex),
      hasMore: pageIndex < totalPages,
    }));

    const heavyResult = await runJdBoundedSync(env, jdHeavy, {
      mode: 'cron',
      updateAutoProgress: true,
    });
    runUpsertedSum += heavyResult.totalUpserted;
    if (heavyResult.outcome === 'completed') break;
  }

  const orderCount = await getDb()
    .prepare(`SELECT COUNT(*) as c FROM orders WHERE provider_id = 'jd'`)
    .first<{c: number}>();
  assert.equal(orderCount?.c, totalPages * JD_PAGE_SIZE);
  assert.equal(runUpsertedSum, totalPages * JD_PAGE_SIZE);

  const adjCount = await getDb()
    .prepare(`SELECT COUNT(*) as c FROM order_adjustments WHERE provider_id = 'jd'`)
    .first<{c: number}>();
  assert.equal(adjCount?.c, 0);

  const progressHeavy = await getJdSyncProgress('jd');
  assert.equal(progressHeavy.pending, null);
  assert.equal(progressHeavy.cursorEndIso, heavyWinEnd);

  const jdHeavyIdle = new JdUnionProvider(env);
  jdHeavyIdle.setOrderPageFetcherForTests(async () => ({
    ok: true,
    orders: [],
    hasMore: false,
  }));
  const idleRun = await runJdBoundedSync(env, jdHeavyIdle, {
    mode: 'cron',
    updateAutoProgress: true,
  });
  assert.equal(idleRun.totalUpserted, 0);

  console.log('ALL SYNC BUDGET & CURSOR VERIFICATIONS PASSED.');
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  runSyncBudgetTests().catch((err) => {
    console.error('Sync budget verification failed:', err);
    process.exit(1);
  });
}