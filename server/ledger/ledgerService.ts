import crypto from 'crypto';
import type {
  ConversionRecordDTO,
  DataOrigin,
  LedgerTotalsByCurrency,
  OrderNormalizedStatus,
  OrderRecordDTO,
  PlatformId,
  SyncStateDTO,
} from '../../src/shared/contracts.ts';
import {getDb} from '../db/database.ts';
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

export function recordConversion(input: RecordConversionInput): string {
  const db = getDb();
  const id = `c_${crypto.randomBytes(8).toString('hex')}`;
  db.prepare(
    `INSERT INTO conversions (
      id, request_id, platform, source, material_summary, material_id,
      original_url, promotion_url, deep_link, status, error_code,
      estimated_commission_minor, currency, latency_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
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
  );
  return id;
}

/**
 * Idempotently upserts synced orders keyed by (provider_id, provider_order_line_id).
 * Re-syncing the same order never duplicates revenue; status/amount changes append to order_adjustments.
 */
export function upsertSyncedOrders(
  providerId: PlatformId,
  orders: NormalizedSyncedOrder[]
): {upsertedCount: number; adjustedCount: number} {
  const db = getDb();
  const now = new Date().toISOString();

  const selectExisting = db.prepare(`
    SELECT id, normalized_status, estimated_commission_minor, settled_commission_minor, paid_amount_minor
    FROM orders
    WHERE provider_id = ? AND provider_order_line_id = ?
  `);

  const insertOrder = db.prepare(`
    INSERT INTO orders (
      provider_id, provider_order_id, provider_order_line_id, source, item_title, sku_id,
      raw_status, normalized_status, paid_amount_minor, estimated_commission_minor,
      settled_commission_minor, currency, scale, ordered_at, settled_at,
      raw_summary_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateOrder = db.prepare(`
    UPDATE orders SET
      item_title = ?,
      raw_status = ?,
      normalized_status = ?,
      paid_amount_minor = ?,
      estimated_commission_minor = ?,
      settled_commission_minor = ?,
      settled_at = ?,
      raw_summary_json = ?,
      updated_at = ?
    WHERE id = ?
  `);

  const insertAdjustment = db.prepare(`
    INSERT INTO order_adjustments (
      order_id, provider_id, provider_order_line_id,
      previous_status, new_status,
      previous_estimated_minor, new_estimated_minor,
      previous_settled_minor, new_settled_minor,
      reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let upsertedCount = 0;
  let adjustedCount = 0;

  const tx = db.transaction(() => {
    for (const order of orders) {
      const existing = selectExisting.get(providerId, order.providerOrderLineId) as
        | {
            id: number;
            normalized_status: string;
            estimated_commission_minor: number;
            settled_commission_minor: number;
            paid_amount_minor: number;
          }
        | undefined;

      if (!existing) {
        insertOrder.run(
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
        );
        upsertedCount += 1;
      } else {
        const changed =
          existing.normalized_status !== order.normalizedStatus ||
          existing.estimated_commission_minor !== order.estimatedCommissionMinor ||
          existing.settled_commission_minor !== order.settledCommissionMinor ||
          existing.paid_amount_minor !== order.paidAmountMinor;

        if (changed) {
          updateOrder.run(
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
          );

          const reason =
            typeof order.rawSummary.adjustment === 'string'
              ? order.rawSummary.adjustment
              : `状态/佣金变更：${existing.normalized_status} → ${order.normalizedStatus}`;

          insertAdjustment.run(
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
          );
          adjustedCount += 1;
        }
      }
    }
  });

  tx();
  return {upsertedCount, adjustedCount};
}

export function recordSyncRun(params: {
  providerId: PlatformId;
  source: DataOrigin;
  windowStart: string;
  windowEnd: string;
  watermark: string | null;
  status: 'success' | 'failed' | 'blocked';
  fetchedCount: number;
  upsertedCount: number;
  adjustedCount: number;
  errorMessage?: string | null;
}): SyncStateDTO {
  const db = getDb();
  const createdAt = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO sync_state (
        provider_id, source, window_start, window_end, watermark,
        status, fetched_count, upserted_count, adjusted_count, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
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
    );

  return {
    id: Number(info.lastInsertRowid),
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

/**
 * Aggregates ledger totals strictly separated by currency and dataOrigin (provider_api vs sandbox_test).
 * Uses integer minor-unit sums only (never binary floating point).
 */
export function getLedgerSummary(filters: {
  origin: DataOrigin;
  platform?: PlatformId | 'all';
  from?: string;
  to?: string;
}): LedgerTotalsByCurrency[] {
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

  const rows = db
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
      WHERE ${clauses.join(' AND ')}
      GROUP BY currency, scale`
    )
    .all(...args) as Array<{
    currency: string;
    scale: number;
    order_count: number;
    estimated_minor: number;
    pending_minor: number;
    settled_minor: number;
    invalidated_minor: number;
  }>;

  const syncRow = db
    .prepare(
      `SELECT MAX(created_at) AS last_synced FROM sync_state WHERE source = ? AND status = 'success'`
    )
    .get(filters.origin) as {last_synced: string | null} | undefined;

  if (rows.length === 0) {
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

  return rows.map((r) => ({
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

export function listOrders(filters: {
  origin: DataOrigin;
  platform?: PlatformId | 'all';
  status?: OrderNormalizedStatus | 'all';
  limit?: number;
}): OrderRecordDTO[] {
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

  const rows = db
    .prepare(
      `SELECT
        o.*,
        (SELECT COUNT(*) FROM order_adjustments a WHERE a.order_id = o.id) AS adjustment_count
      FROM orders o
      WHERE ${clauses.join(' AND ')}
      ORDER BY o.ordered_at DESC, o.id DESC
      LIMIT ?`
    )
    .all(...args) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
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

export function listConversions(filters: {
  platform?: PlatformId | 'all';
  status?: 'converted' | 'failed' | 'ambiguous' | 'all';
  limit?: number;
}): ConversionRecordDTO[] {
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

  const rows = db
    .prepare(
      `SELECT * FROM conversions ${where} ORDER BY created_at DESC LIMIT ?`
    )
    .all(...args) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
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

export function listSyncHistory(limit = 30): SyncStateDTO[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM sync_state ORDER BY id DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 100)) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: Number(r.id),
    providerId: r.provider_id as PlatformId,
    source: r.source as DataOrigin,
    windowStart: String(r.window_start),
    windowEnd: String(r.window_end),
    watermark: r.watermark ? String(r.watermark) : null,
    status: r.status as 'success' | 'failed' | 'blocked',
    fetchedCount: Number(r.fetched_count),
    upsertedCount: Number(r.upserted_count),
    adjustedCount: Number(r.adjusted_count),
    errorMessage: r.error_message ? String(r.error_message) : null,
    createdAt: String(r.created_at),
  }));
}

function escapeCsvCell(val: unknown): string {
  const raw = val === null || val === undefined ? '' : String(val);
  // Prevent CSV spreadsheet formula injection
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
