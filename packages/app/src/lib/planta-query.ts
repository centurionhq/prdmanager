/** What the Planta table shows for a view state: rows, order and counts (SDD-143 D5/D6/D7). Pure. */
import { STATIONS, type FeatureLineDto, type Station } from '@prdm/contracts';
import { filterItems, searchItems, sortItems, type SortState } from './filter-sort.js';
import { isDelivered, isHiddenWithoutHistory, isStopped, lineStation, toPlantaRows, type PlantaRow } from './planta-rows.js';
import type { PlantaSortKey, PlantaStopped, PlantaViewState } from './planta-view-state.js';

export const PLANTA_PAGE_SIZE = 25;

export interface PlantaQueryResult {
  /** Every row that passes search and filters, in order. */
  readonly rows: readonly PlantaRow[];
  /** `rows.length`: the total a paginator reports. */
  readonly filteredTotal: number;
  /** The asked page, brought back to the last one when it points past it. */
  readonly page: number;
  /** The slice of `rows` on that page. A BC row carries its PRDs, so a page never splits them. */
  readonly pageRows: readonly PlantaRow[];
  /** Initiatives of the view plus the history, before search and filters ("N de M"). */
  readonly total: number;
  /** Delivered rows of the view that only the history adds (the ones already on screen are not counted). */
  readonly historyCount: number;
  readonly stationCounts: Readonly<Record<Station, number>>;
  /** Stopped rows at each station, whatever the Estación and Detenida filters say (SDD-169 D1). */
  readonly stoppedByStation: Readonly<Record<Station, number>>;
  readonly stoppedCounts: Readonly<Record<PlantaStopped, number>>;
}

type Predicate = (row: PlantaRow) => boolean;

function compareValue(key: PlantaSortKey, row: PlantaRow): string | number | undefined {
  const { feature } = row;
  switch (key) {
    case 'id':
      return feature.id;
    case 'iniciativa':
      return feature.title;
    case 'estacion':
      return STATIONS.indexOf(lineStation(feature));
    case 'avance':
      return feature.progress.total === 0 ? undefined : feature.progress.done / feature.progress.total;
    case 'detenida':
      // Not stopped goes after every station, so reversing the direction reverses the whole column.
      return feature.andonStation === undefined ? STATIONS.length : STATIONS.indexOf(feature.andonStation);
  }
}

/** Without a chosen order: stopped, then the rest still in progress, then delivered. */
function defaultRank(row: PlantaRow): number {
  if (isStopped(row)) return 0;
  return isDelivered(row) ? 2 : 1;
}

function sortRows(rows: readonly PlantaRow[], sort: SortState<PlantaSortKey> | undefined): PlantaRow[] {
  if (!sort) return sortItems(rows, defaultRank, 'asc');
  return sortItems(rows, (row) => compareValue(sort.key, row), sort.direction);
}

function countByStation(rows: readonly PlantaRow[]): Record<Station, number> {
  return Object.fromEntries(
    STATIONS.map((station) => [station, rows.filter((row) => lineStation(row.feature) === station).length]),
  ) as Record<Station, number>;
}

function paginate(rows: readonly PlantaRow[], asked: number): Pick<PlantaQueryResult, 'page' | 'pageRows'> {
  const page = Math.min(asked, Math.max(1, Math.ceil(rows.length / PLANTA_PAGE_SIZE)));
  return { page, pageRows: rows.slice((page - 1) * PLANTA_PAGE_SIZE, page * PLANTA_PAGE_SIZE) };
}

export function applyPlantaView(features: readonly FeatureLineDto[], state: PlantaViewState): PlantaQueryResult {
  const viewRows = toPlantaRows(features, state.view);
  const history = state.history || state.stations.includes('entregado');
  const inUniverse: Predicate = (row) => history || !isHiddenWithoutHistory(row, state.view);
  const inStations: Predicate = (row) => state.stations.length === 0 || state.stations.includes(lineStation(row.feature));
  const inStopped: Predicate = (row) => state.stopped === null || isStopped(row) === (state.stopped === 'si');

  const universe = viewRows.filter(inUniverse);
  const found = searchItems(viewRows, state.query, (row) => [row.feature.id, row.feature.title]);
  // Over `found`, not the universe: the Entregado count stays visible with the history off.
  const forStationCounts = found.filter(inStopped);
  const forStoppedCounts = filterItems(found, [inUniverse, inStations]);
  const stopped = forStoppedCounts.filter(isStopped).length;
  const rows = sortRows(filterItems(found, [inUniverse, inStations, inStopped]), state.sort);

  return {
    rows,
    filteredTotal: rows.length,
    ...paginate(rows, state.page),
    total: universe.length,
    historyCount: viewRows.filter((row) => isHiddenWithoutHistory(row, state.view)).length,
    stationCounts: countByStation(forStationCounts),
    stoppedByStation: countByStation(filterItems(found, [inUniverse, isStopped])),
    stoppedCounts: { si: stopped, no: forStoppedCounts.length - stopped },
  };
}
