/** What both graph engines do to the rows they read, apart from the query language. */
import { mirrorPathFor } from './paths.js';
import { ageDaysFrom } from './work-order-age.js';
import type { UntracedCommits, WorkOrderPage, WorkOrderSummary } from './types.js';

/** Las lecturas de indicadores recorren el proyecto entero: el motor las corta acá, aunque quien las pidió ya se haya ido. */
export const METRICS_TIMEOUT_MS = 20_000;

/** Tope de `untracedCommits.items`: el conteo (`total`) sigue exacto aunque la lista se corte. */
export const UNTRACED_COMMITS_LIMIT = 200;

export type WorkOrderRow = Omit<WorkOrderSummary, 'mirrorPath' | 'ageDays'>;

export type WorkOrderPageRow = Omit<WorkOrderPage, 'items'> & { items: WorkOrderRow[] };

export type UntracedRow = Omit<UntracedCommits, 'truncated' | 'byClass'> & { mergeCount: number; bookkeepingCount: number; codeCount: number };

export const withMirrorPath = (row: WorkOrderRow): WorkOrderSummary => ({ ...row, mirrorPath: mirrorPathFor(row.id) });

/** Sólo `listWorkOrders` trae fechas; `queryWorkOrders` no debe inventar `ageDays` (SDD-075 D1). */
export const withDates = (row: WorkOrderRow): WorkOrderSummary => ({ ...withMirrorPath(row), ageDays: ageDaysFrom(row.createdAt ?? null) });

export const searchLimit = (limit = 10): number => Math.min(Math.max(Math.floor(limit), 1), 100);

const DEFAULT_WORK_ORDER_LIMIT = 25;
const MAX_WORK_ORDER_LIMIT = 200;

export const pageBounds = (filter: { limit?: number; offset?: number }): { limit: number; offset: number } => ({
  limit: Math.min(Math.max(filter.limit ?? DEFAULT_WORK_ORDER_LIMIT, 1), MAX_WORK_ORDER_LIMIT),
  offset: Math.max(filter.offset ?? 0, 0),
});

export function untracedResult(row: UntracedRow | undefined): UntracedCommits {
  // Sin commits sin trazar el subquery no devuelve filas: es el caso sano, no un error.
  if (!row) return { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] };
  const total = Number(row.total);
  const byClass = { merge: Number(row.mergeCount), bookkeeping: Number(row.bookkeepingCount), code: Number(row.codeCount) };
  return { total, danglingRefs: Number(row.danglingRefs), byClass, truncated: total > row.items.length, items: row.items };
}
