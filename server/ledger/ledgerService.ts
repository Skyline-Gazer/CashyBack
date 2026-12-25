import {randomBytes} from 'node:crypto';
import type {
  ConversionRecordDTO,
  DataOrigin,
  LedgerTotalsByCurrency,
  OrderNormalizedStatus,
  OrderRecordDTO,
  PlatformId,
  SyncStateDTO,
} from '../../src/shared/contracts.ts';
import {getDb} from '../db/context.ts';
import type {NormalizedSyncedOrder} from '../providers/types.ts';

export interface RecordConversionInput {
  requestId: string;
  platform: PlatformId | 'unknown';
  source: DataOrigin;
  materialSummary: string;
  materialId?: string | null;
  originalUrl?: string | null;
  promotionUrl?: string | null;
  deepLink?: string | null;
  status: 'converted' | 'failed' | 'ambiguous';
  errorCode?: string | null;
  estimatedCommissionMinor?: number | null;
  currency?: string;
  latencyMs: number;
}

export async function recordConversion(input: RecordConversionInput): Promise<string> {
  const db = getDb();
  const id = `c_${randomBytes(8).toString('hex')}`;
  await db
    .prepare(
      `INSERT INTO conversions (
      id, request_id, platform, source, material_summary, material_id,
      original_url, promotion_url, deep_link, status, error_code,
      estimated_commission_minor, currency, latency_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.requestId,
      input.platform,
      input.source,
      input.materialSummary,
      input.materialId ?? null,
      input.originalUrl ?? null,
      input.promotionUrl ?? null,
      input.deepLink ?? null,
      input.status,
      input.errorCode ?? null,
      input.estimatedCommissionMinor ?? null,
      input.currency ?? 'CNY',
      Math.max(0, Math.round(input.latencyMs)),
      new Date().toISOString()
    )
    .run();
  return id;
}

export async function upsertSyncedOrders(
  providerId: PlatformId,
  orders: NormalizedSyncedOrder[]
): Promise<{upsertedCount: number; adjustedCount: number}> {
  const db = getDb();
  const now = new Date().toISOString();
  let upsertedCount = 0;
  let adjustedCount = 0;

  for (const order of orders) {
    const existing = await db
      .prepare(
        `SELECT id, normalized_status, estimated_commission_minor, settled_commission_minor, paid_amount_minor
         FROM orders WHERE provider_id = ? AND provider_order_line_id = ?`
      )
      .bind(providerId, order.providerOrderLineId)
      .first<{
        id: number;
        normalized_status: string;
        estimated_commission_minor: number;
        settled_commission_minor: number;
        paid_amount_minor: number;
      }>();

    if (!existing) {
      await db
        .prepare(
          `INSERT INTO orders (
          provider_id, provider_order_id, provider_order_line_id, source, item_title, sku_id,
          raw_status, normalized_status, paid_amount_minor, estimated_commission_minor,
          settled_commission_minor, currency, scale, ordered_at, settled_at,
          raw_summary_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          providerId,
          order.providerOrderId,
          order.providerOrderLineId,
          order.source,
          order.itemTitle,
          order.skuId,
          order.rawStatus,
          order.normalizedStatus,
          order.paidAmountMinor,
          order.estimatedCommissionMinor,
          order.settledCommissionMinor,
          order.currency,
          order.scale,
          order.orderedAt,
          order.settledAt,
          JSON.stringify(order.rawSummary),
          now,
          now
        )
        .run();
      upsertedCount += 1;
    } else {
      const changed =
        existing.normalized_status !== order.normalizedStatus ||
        existing.estimated_commission_minor !== order.estimatedCommissionMinor ||
        existing.settled_commission_minor !== order.settledCommissionMinor ||
        existing.paid_amount_minor !== order.paidAmountMinor;

      if (changed) {
        await db
          .prepare(
            `UPDATE orders SET
          item_title = ?, raw_status = ?, normalized_status = ?,
          paid_amount_minor = ?, estimated_commission_minor = ?, settled_commission_minor = ?,
          settled_at = ?, raw_summary_json = ?, updated_at = ?
         WHERE id = ?`
          )
          .bind(
            order.itemTitle,
            order.rawStatus,
            order.normalizedStatus,
            order.paidAmountMinor,
            order.estimatedCommissionMinor,
            order.settledCommissionMinor,
            order.settledAt,
            JSON.stringify(order.rawSummary),
            now,
            existing.id
          )
          .run();

        const reason =
          typeof order.rawSummary.adjustment === 'string'
            ? order.rawSummary.adjustment
            : `状态/佣金变更：${existing.normalized_status} → ${order.normalizedStatus}`;

        await db
          .prepare(
            `INSERT INTO order_adjustments (
            order_id, provider_id, provider_order_line_id,
            previous_status, new_status,
            previous_estimated_minor, new_estimated_minor,
            previous_settled_minor, new_settled_minor,
            reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            existing.id,
            providerId,
            order.providerOrderLineId,
            existing.normalized_status,
            order.normalizedStatus,
            existing.estimated_commission_minor,
            order.estimatedCommissionMinor,
            existing.settled_commission_minor,
            order.settledCommissionMinor,
            reason,
            now
          )
          .run();
        adjustedCount += 1;
      }
    }
  }

  return {upsertedCount, adjustedCount};
}

export async function recordSyncRun(params: {
  providerId: PlatformId;
  source: DataOrigin;
  windowStart: string;
  windowEnd: string;
  watermark: string | null;
  status: 'success' | 'partial' | 'failed' | 'blocked';
  fetchedCount: number;
  upsertedCount: number;
  adjustedCount: number;
  errorMessage?: string | null;
}): Promise<SyncStateDTO> {
  const db = getDb();
  const createdAt = new Date().toISOString();
  const info = await db
    .prepare(
      `INSERT INTO sync_state (
        provider_id, source, window_start, window_end, watermark,
        status, fetched_count, upserted_count, adjusted_count, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      params.providerId,
      params.source,
      params.windowStart,
      params.windowEnd,
      params.watermark,
      params.status,
      params.fetchedCount,
      params.upsertedCount,
      params.adjustedCount,
      params.errorMessage ?? null,
      createdAt
    )
    .run();

  return {
    id: Number(info.meta.last_row_id),
    providerId: params.providerId,
    source: params.source,
    windowStart: params.windowStart,
    windowEnd: params.windowEnd,
    watermark: params.watermark,
    status: params.status,
    fetchedCount: params.fetchedCount,
    upsertedCount: params.upsertedCount,
    adjustedCount: params.adjustedCount,
    errorMessage: params.errorMessage ?? null,
    createdAt,
  };
}

export async function getLedgerSummary(filters: {
  origin: DataOrigin;
  platform?: PlatformId | 'all';
  from?: string;
  to?: string;
}): Promise<LedgerTotalsByCurrency[]> {
  const db = getDb();
  const clauses: string[] = ['source = ?'];
  const args: unknown[] = [filters.origin];

  if (filters.platform && filters.platform !== 'all') {
    clauses.push('provider_id = ?');
    args.push(filters.platform);
  }
  if (filters.from) {
    clauses.push('ordered_at >= ?');
    args.push(filters.from);
  }
  if (filters.to) {
    clauses.push('ordered_at <= ?');
    args.push(filters.to);
  }

  const where = clauses.join(' AND ');
  const rows = await db
    .prepare(
      `SELECT
        currency,
        scale,
        COUNT(*) AS order_count,
        COALESCE(SUM(CASE WHEN normalized_status = 'estimated' THEN estimated_commission_minor ELSE 0 END), 0) AS estimated_minor,
        COALESCE(SUM(CASE WHEN normalized_status = 'pending' THEN estimated_commission_minor ELSE 0 END), 0) AS pending_minor,
        COALESCE(SUM(CASE WHEN normalized_status = 'settled' THEN settled_commission_minor ELSE 0 END), 0) AS settled_minor,
        COALESCE(SUM(CASE WHEN normalized_status = 'invalidated' THEN paid_amount_minor ELSE 0 END), 0) AS invalidated_minor
      FROM orders
      WHERE ${where}
      GROUP BY currency, scale`
    )
    .bind(...args)
    .all<{
      currency: string;
      scale: number;
      order_count: number;
      estimated_minor: number;
      pending_minor: number;
      settled_minor: number;
      invalidated_minor: number;
    }>();

  const syncRow = await db
    .prepare(
      `SELECT MAX(created_at) AS last_synced FROM sync_state WHERE source = ? AND status = 'success'`
    )
    .bind(filters.origin)
    .first<{last_synced: string | null}>();

  if (rows.results.length === 0) {
    return [
      {
        currency: 'CNY',
        scale: 100,
        estimatedMinor: 0,
        pendingMinor: 0,
        settledMinor: 0,
        invalidatedMinor: 0,
        orderCount: 0,
        lastSyncedAt: syncRow?.last_synced ?? null,
        dataOrigin: filters.origin,
      },
    ];
  }

  return rows.results.map((r) => ({
    currency: r.currency,
    scale: r.scale,
    estimatedMinor: r.estimated_minor,
    pendingMinor: r.pending_minor,
    settledMinor: r.settled_minor,
    invalidatedMinor: r.invalidated_minor,
    orderCount: r.order_count,
    lastSyncedAt: syncRow?.last_synced ?? null,
    dataOrigin: filters.origin,
  }));
}

export async function listOrders(filters: {
  origin: DataOrigin;
  platform?: PlatformId | 'all';
  status?: OrderNormalizedStatus | 'all';
  limit?: number;
}): Promise<OrderRecordDTO[]> {
  const db = getDb();
  const clauses: string[] = ['o.source = ?'];
  const args: unknown[] = [filters.origin];

  if (filters.platform && filters.platform !== 'all') {
    clauses.push('o.provider_id = ?');
    args.push(filters.platform);
  }
  if (filters.status && filters.status !== 'all') {
    clauses.push('o.normalized_status = ?');
    args.push(filters.status);
  }

  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
  args.push(limit);

  const rows = await db
    .prepare(
      `SELECT
        o.*,
        (SELECT COUNT(*) FROM order_adjustments a WHERE a.order_id = o.id) AS adjustment_count
      FROM orders o
      WHERE ${clauses.join(' AND ')}
      ORDER BY o.ordered_at DESC, o.id DESC
      LIMIT ?`
    )
    .bind(...args)
    .all<Record<string, unknown>>();

  return rows.results.map((r) => ({
    id: Number(r.id),
    providerId: r.provider_id as PlatformId,
    providerOrderId: String(r.provider_order_id),
    providerOrderLineId: String(r.provider_order_line_id),
    source: r.source as DataOrigin,
    itemTitle: String(r.item_title),
    skuId: r.sku_id ? String(r.sku_id) : null,
    rawStatus: String(r.raw_status),
    normalizedStatus: r.normalized_status as OrderNormalizedStatus,
    paidAmountMinor: Number(r.paid_amount_minor),
    estimatedCommissionMinor: Number(r.estimated_commission_minor),
    settledCommissionMinor: Number(r.settled_commission_minor),
    currency: String(r.currency),
    scale: Number(r.scale),
    orderedAt: String(r.ordered_at),
    settledAt: r.settled_at ? String(r.settled_at) : null,
    updatedAt: String(r.updated_at),
    adjustmentCount: Number(r.adjustment_count ?? 0),
  }));
}

export async function listConversions(filters: {
  platform?: PlatformId | 'all';
  status?: 'converted' | 'failed' | 'ambiguous' | 'all';
  limit?: number;
}): Promise<ConversionRecordDTO[]> {
  const db = getDb();
  const clauses: string[] = [];
  const args: unknown[] = [];

  if (filters.platform && filters.platform !== 'all') {
    clauses.push('platform = ?');
    args.push(filters.platform);
  }
  if (filters.status && filters.status !== 'all') {
    clauses.push('status = ?');
    args.push(filters.status);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
  args.push(limit);

  const rows = await db
    .prepare(`SELECT * FROM conversions ${where} ORDER BY created_at DESC LIMIT ?`)
    .bind(...args)
    .all<Record<string, unknown>>();

  return rows.results.map((r) => ({
    id: String(r.id),
    platform: r.platform as PlatformId,
    source: r.source as DataOrigin,
    materialSummary: String(r.material_summary),
    materialId: r.material_id ? String(r.material_id) : null,
    originalUrl: r.original_url ? String(r.original_url) : null,
    promotionUrl: r.promotion_url ? String(r.promotion_url) : null,
    status: r.status as 'converted' | 'failed' | 'ambiguous',
    errorCode: r.error_code ? String(r.error_code) : null,
    estimatedCommissionMinor:
      r.estimated_commission_minor === null || r.estimated_commission_minor === undefined
        ? null
        : Number(r.estimated_commission_minor),
    currency: String(r.currency),
    latencyMs: Number(r.latency_ms),
    createdAt: String(r.created_at),
  }));
}

export async function listSyncHistory(limit = 30): Promise<SyncStateDTO[]> {
  const db = getDb();
  const rows = await db
    .prepare('SELECT * FROM sync_state ORDER BY id DESC LIMIT ?')
    .bind(Math.min(Math.max(limit, 1), 100))
    .all<Record<string, unknown>>();

  return rows.results.map((r) => ({
    id: Number(r.id),
    providerId: r.provider_id as PlatformId,
    source: r.source as DataOrigin,
    windowStart: String(r.window_start),
    windowEnd: String(r.window_end),
    watermark: r.watermark ? String(r.watermark) : null,
    status: r.status as 'success' | 'partial' | 'failed' | 'blocked',
    fetchedCount: Number(r.fetched_count),
    upsertedCount: Number(r.upserted_count),
    adjustedCount: Number(r.adjusted_count),
    errorMessage: r.error_message ? String(r.error_message) : null,
    createdAt: String(r.created_at),
  }));
}

function escapeCsvCell(val: unknown): string {
  const raw = val === null || val === undefined ? '' : String(val);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportOrdersAsCsv(orders: OrderRecordDTO[]): string {
  const headers = [
    'provider_id',
    'data_origin',
    'provider_order_id',
    'provider_order_line_id',
    'item_title',
    'raw_status',
    'normalized_status',
    'paid_amount',
    'estimated_commission',
    'settled_commission',
    'currency',
    'ordered_at',
    'settled_at',
    'adjustment_count',
  ];

  const lines = [headers.join(',')];
  for (const o of orders) {
    const scale = o.scale || 100;
    lines.push(
      [
        o.providerId,
        o.source,
        o.providerOrderId,
        o.providerOrderLineId,
        o.itemTitle,
        o.rawStatus,
        o.normalizedStatus,
        (o.paidAmountMinor / scale).toFixed(2),
        (o.estimatedCommissionMinor / scale).toFixed(2),
        (o.settledCommissionMinor / scale).toFixed(2),
        o.currency,
        o.orderedAt,
        o.settledAt ?? '',
        o.adjustmentCount,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}

export interface JdPendingWindow {
  windowStartIso: string;
  windowEndIso: string;
  nextPageIndex: number;
}

export interface JdSyncProgress {
  cursorEndIso: string | null;
  pending: JdPendingWindow | null;
}

export async function getJdSyncProgress(providerId: string): Promise<JdSyncProgress> {
  const row = await getDb()
    .prepare(
      `SELECT cursor_end_iso, pending_window_start, pending_window_end, pending_next_page
       FROM provider_sync_cursor WHERE provider_id = ?`
    )
    .bind(providerId)
    .first<{
      cursor_end_iso: string;
      pending_window_start: string | null;
      pending_window_end: string | null;
      pending_next_page: number | null;
    }>();

  if (!row) {
    return {cursorEndIso: null, pending: null};
  }

  const pending =
    row.pending_window_start && row.pending_window_end && row.pending_next_page
      ? {
          windowStartIso: row.pending_window_start,
          windowEndIso: row.pending_window_end,
          nextPageIndex: row.pending_next_page,
        }
      : null;

  return {cursorEndIso: row.cursor_end_iso ?? null, pending};
}

export async function setJdSyncProgress(
  providerId: string,
  progress: JdSyncProgress
): Promise<void> {
  const now = new Date().toISOString();
  const pending = progress.pending;
  await getDb()
    .prepare(
      `INSERT INTO provider_sync_cursor (
        provider_id, cursor_end_iso, updated_at,
        pending_window_start, pending_window_end, pending_next_page
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET
        cursor_end_iso = excluded.cursor_end_iso,
        updated_at = excluded.updated_at,
        pending_window_start = excluded.pending_window_start,
        pending_window_end = excluded.pending_window_end,
        pending_next_page = excluded.pending_next_page`
    )
    .bind(
      providerId,
      progress.cursorEndIso && progress.cursorEndIso !== '1970-01-01T00:00:00.000Z'
        ? progress.cursorEndIso
        : '1970-01-01T00:00:00.000Z',
      now,
      pending?.windowStartIso ?? null,
      pending?.windowEndIso ?? null,
      pending?.nextPageIndex ?? null
    )
    .run();
}

/** @deprecated use getJdSyncProgress */
export async function getSyncCursor(providerId: string): Promise<string | null> {
  return (await getJdSyncProgress(providerId)).cursorEndIso;
}