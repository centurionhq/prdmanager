/** View state of the Planta table as it lives in the URL (SDD-143 D4/D5). Pure: never mutates. */
import { STATIONS, type Station } from '@prdm/contracts';
import type { SortState } from './filter-sort.js';
import type { PlantaView } from './planta-rows.js';

const SORT_KEYS = ['id', 'iniciativa', 'estacion', 'avance', 'detenida'] as const;
export type PlantaSortKey = (typeof SORT_KEYS)[number];
export type PlantaStopped = 'si' | 'no';

export interface PlantaViewState {
  readonly view: PlantaView;
  readonly history: boolean;
  readonly query: string;
  readonly stations: readonly Station[];
  readonly stopped: PlantaStopped | null;
  readonly sort: SortState<PlantaSortKey> | undefined;
  /** Starts at 1; it may point past the last page, `applyPlantaView` is who knows how many there are. */
  readonly page: number;
}

const DELIVERED: Station = 'entregado';

function parseStations(value: string | null): Station[] {
  const requested = (value ?? '').split(',');
  return [...new Set(requested)].filter((entry): entry is Station => (STATIONS as readonly string[]).includes(entry));
}

function parseStopped(value: string | null): PlantaStopped | null {
  return value === 'si' || value === 'no' ? value : null;
}

function parseSort(value: string | null): SortState<PlantaSortKey> | undefined {
  const [rawKey, direction, ...rest] = (value ?? '').split(':');
  const key = SORT_KEYS.find((candidate) => candidate === rawKey);
  if (key === undefined || rest.length > 0 || (direction !== 'asc' && direction !== 'desc')) return undefined;
  return { key, direction };
}

function parsePage(value: string | null): number {
  const page = /^[1-9]\d*$/.test(value ?? '') ? Number(value) : 1;
  return Number.isSafeInteger(page) ? page : 1;
}

export function parsePlantaViewState(params: URLSearchParams): PlantaViewState {
  const stations = parseStations(params.get('estacion'));
  return {
    view: params.get('vista') === 'prd' ? 'prd' : 'bc',
    history: params.get('historial') === '1' || stations.includes(DELIVERED),
    query: params.get('q') ?? '',
    stations,
    stopped: parseStopped(params.get('detenida')),
    sort: parseSort(params.get('orden')),
    page: parsePage(params.get('page')),
  };
}

/** Returns `base` with this state written over it: defaults are omitted, foreign parameters are kept. */
export function serializePlantaViewState(state: PlantaViewState, base: URLSearchParams): URLSearchParams {
  const entries: readonly (readonly [string, string])[] = [
    ['vista', state.view === 'prd' ? 'prd' : ''],
    ['historial', state.history || state.stations.includes(DELIVERED) ? '1' : ''],
    ['q', state.query],
    ['estacion', state.stations.join(',')],
    ['detenida', state.stopped ?? ''],
    ['orden', state.sort ? `${state.sort.key}:${state.sort.direction}` : ''],
    ['page', state.page > 1 ? String(state.page) : ''],
  ];
  const result = new URLSearchParams(base);
  for (const [name, value] of entries) {
    if (value === '') result.delete(name);
    else result.set(name, value);
  }
  return result;
}

/** Any change of view, history, search, filter or order starts over at the first page (FR-092). */
export function resetPageOnChange(current: PlantaViewState, next: PlantaViewState): PlantaViewState {
  // Compared as URLs, so what reads the same (history implied by Entregado) is not a change.
  const listing = (state: PlantaViewState): string => serializePlantaViewState({ ...state, page: 1 }, new URLSearchParams()).toString();
  return listing(current) === listing(next) ? next : { ...next, page: 1 };
}

/** Drops search and column filters; view, history and order stay. */
export function clearFilters(state: PlantaViewState): PlantaViewState {
  return { ...state, query: '', stations: [], stopped: null };
}

/** Turning the history off also removes the Entregado filter, which needs it (D5). */
export function toggleHistory(state: PlantaViewState): PlantaViewState {
  if (!state.history) return { ...state, history: true };
  return { ...state, history: false, stations: state.stations.filter((station) => station !== DELIVERED) };
}
