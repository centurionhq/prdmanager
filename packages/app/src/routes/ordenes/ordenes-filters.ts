/**
 * Pure URL-parsing, server-query mapping and sort helpers for the Órdenes de trabajo table (SDD-013,
 * WO-360; SDD-064). Filtering, counting and paging happen server-side — kept free of React so the
 * mapping stays unit-testable on its own.
 */
import type { WorkOrderQueryFilter, WorkOrderSummary } from '@prdm/core';
import type { StatusBadgeWorkOrderStatus } from '../../components/index.js';
import { sortItems, type SortState } from '../../lib/filter-sort.js';
import { ordenesMessages } from './ordenes.messages.js';

const KNOWN_WORK_ORDER_STATUSES: readonly StatusBadgeWorkOrderStatus[] = ['pending', 'in_progress', 'out_of_sync', 'done', 'archived'];

/** `WorkOrderSummary.status` is a bare `string` server-side; narrows it to `StatusBadge`'s own literal
 * union, falling back to `'pending'` for a status this UI doesn't know about yet rather than crashing. */
export function asWorkOrderStatus(status: string): StatusBadgeWorkOrderStatus {
  return (KNOWN_WORK_ORDER_STATUSES as readonly string[]).includes(status) ? (status as StatusBadgeWorkOrderStatus) : 'pending';
}

export type OrdenesStatusFilter = 'todas' | 'pending' | 'in_progress' | 'out_of_sync' | 'done' | 'archived';
export type OrdenesActorFilter = 'todos' | 'agentes' | 'developers' | 'sin-asignar' | 'mio';

export interface OrdenesStatusOption {
  readonly value: OrdenesStatusFilter;
  readonly label: string;
}

/** The label is a getter so it is read in the locale current at render time. */
function statusOption(value: OrdenesStatusFilter): OrdenesStatusOption {
  return {
    value,
    get label() {
      return ordenesMessages().statusFilter[value];
    },
  };
}

export const ORDENES_STATUS_OPTIONS: readonly OrdenesStatusOption[] = (
  ['todas', 'pending', 'in_progress', 'out_of_sync', 'done', 'archived'] as const
).map(statusOption);

export interface OrdenesActorOption {
  readonly value: OrdenesActorFilter;
  readonly label: string;
}

function actorOption(value: OrdenesActorFilter): OrdenesActorOption {
  return {
    value,
    get label() {
      return ordenesMessages().actor[value];
    },
  };
}

export const ORDENES_ACTOR_OPTIONS: readonly OrdenesActorOption[] = (['todos', 'agentes', 'developers', 'sin-asignar'] as const).map(actorOption);

export const ORDENES_BLUEPRINT_ALL = 'todos';

/** Offered only when the session has a handle (the screen decides); kept out of `ORDENES_ACTOR_OPTIONS`. */
export const ORDENES_ACTOR_SELF_OPTION: OrdenesActorOption = actorOption('mio');

export const ORDENES_PAGE_SIZE = 25;

/** The server's own ceiling on `q` (`workOrdersQuerySchema` in `packages/server/src/api/graph.ts`): over
 * 300 characters it answers `400 invalid query`, which used to turn the screen into the error plate. */
export const ORDENES_QUERY_MAX_LENGTH = 300;

/**
 * Mirrors the server's `docId` regex (`packages/core/src/domain/schema.ts`, `ID_PATTERN`). The app cannot
 * import it as a value — it only type-imports `@prdm/core` (`tests/unit/no-core-value-import.test.ts`) — so
 * the pattern is restated here, next to the field that must satisfy it.
 */
const BLUEPRINT_ID_PATTERN = /^(MRD|PRD|FR|BC|SDD|ADR|WO|ART|FB)-\d{3,9}$/;

const ACTOR_KIND_BY_FILTER: Partial<Record<OrdenesActorFilter, NonNullable<WorkOrderQueryFilter['actorKind']>>> = {
  agentes: 'agent',
  developers: 'dev',
  'sin-asignar': 'unassigned',
};

/** Unknown values fall back to the default so a hand-edited URL never breaks the screen. */
export function parseStatusFilter(value: string | null): OrdenesStatusFilter {
  return ORDENES_STATUS_OPTIONS.some((option) => option.value === value) ? (value as OrdenesStatusFilter) : 'todas';
}

export function parseActorFilter(value: string | null): OrdenesActorFilter {
  const known = [...ORDENES_ACTOR_OPTIONS, ORDENES_ACTOR_SELF_OPTION].some((option) => option.value === value);
  return known ? (value as OrdenesActorFilter) : 'todos';
}

export function parsePage(value: string | null): number {
  if (value === null || !/^\d+$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

/**
 * `?blueprint=` only ever names a document the server would accept: null, an empty value or anything its
 * `docId` regex rejects falls back to «Blueprint: todos» instead of a `400 invalid query` (SDD-064 D6).
 */
export function parseBlueprintFilter(value: string | null): string {
  return value !== null && BLUEPRINT_ID_PATTERN.test(value) ? value : ORDENES_BLUEPRINT_ALL;
}

/** The free text the server accepts for `q`: capped at its own ceiling rather than failing the screen. */
export function parseQueryText(value: string | null): string {
  return (value ?? '').slice(0, ORDENES_QUERY_MAX_LENGTH);
}

export interface OrdenesQueryState {
  readonly status: OrdenesStatusFilter;
  readonly blueprintId: string;
  readonly actor: OrdenesActorFilter;
  readonly query: string;
  readonly page: number;
  readonly handle: string | null;
}

/** Maps the screen's filter state to the server query (SDD-064): the server filters, counts and pages. */
export function toWorkOrderQuery(state: OrdenesQueryState): WorkOrderQueryFilter {
  const q = state.query.trim();
  return {
    limit: ORDENES_PAGE_SIZE,
    offset: (state.page - 1) * ORDENES_PAGE_SIZE,
    status: state.status !== 'todas' ? state.status : undefined,
    blueprint: state.blueprintId !== ORDENES_BLUEPRINT_ALL ? state.blueprintId : undefined,
    actorKind: ACTOR_KIND_BY_FILTER[state.actor],
    assignedTo: state.actor === 'mio' && state.handle !== null ? `dev:${state.handle}` : undefined,
    q: q !== '' ? q : undefined,
  };
}

export type OrdenesSortKey = 'id' | 'title' | 'blueprint' | 'status' | 'assignedTo';

export const ORDENES_DEFAULT_SORT: SortState<OrdenesSortKey> = { key: 'id', direction: 'asc' };

export const ORDENES_SORT_ACCESSORS: Record<OrdenesSortKey, (order: WorkOrderSummary) => string> = {
  id: (order) => order.id,
  title: (order) => order.title,
  blueprint: (order) => order.blueprints[0] ?? '',
  status: (order) => order.status,
  assignedTo: (order) => order.assignedTo ?? '',
};

export function sortWorkOrders(orders: readonly WorkOrderSummary[], sort: SortState<OrdenesSortKey>): WorkOrderSummary[] {
  return sortItems(orders, ORDENES_SORT_ACCESSORS[sort.key], sort.direction);
}
