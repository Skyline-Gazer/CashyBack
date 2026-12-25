/** Max JD routerjson calls per single Worker invocation (cron or manual). */
export const MAX_JD_API_REQUESTS_PER_RUN = 30;

export const OVERLAP_MS = 15 * 60 * 1000;
export const MAX_WINDOW_MS = 60 * 60 * 1000;
export const DEFAULT_LOOKBACK_MS = 72 * 60 * 60 * 1000;

export const JD_PAGE_SIZE = 50;

/** Max order rows written per Worker invocation (full 50-row JD pages; D1 headroom). */
export const MAX_ORDER_ROWS_UPSERT_PER_RUN = 250;