/**
 * The seven-station rail of the Planta (PRD-045, canvas `PlantaRiel.dc.html` / `PlantaRielMobile.dc.html`): one grid
 * shared by the header and the rows, so every sort and filter control sits over the column it acts on. Desktop and 375px
 * render the same DOM; the difference is CSS only. Presentational: rows arrive already filtered and ordered.
 */
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';
import { STATIONS, type FeatureLineDto, type Station } from '@prdm/contracts';
import type { SortState } from '../../lib/filter-sort.js';
import { lineStation, type PlantaRow } from '../../lib/planta-rows.js';
import type { PlantaSortKey } from '../../lib/planta-view-state.js';
import { STATION_META } from '../../lib/station-meta.js';
import { Tooltip } from '../Tooltip/Tooltip';
import styles from './PlantaRail.module.css';

export const ordersPanelId = (id: string): string => `linea-ordenes-${id}`;

export interface PlantaRailProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly rows: readonly PlantaRow[];
  readonly sort: SortState<PlantaSortKey> | undefined;
  /** `undefined` goes back to the default order. */
  readonly onSortChange: (sort: SortState<PlantaSortKey> | undefined) => void;
  readonly selectedStations: readonly Station[];
  readonly onToggleStation: (station: Station) => void;
  readonly openOrdersId: string | null;
  readonly onToggleOrders: (feature: FeatureLineDto) => void;
  readonly stationFilter: ReactNode;
  readonly stoppedFilter: ReactNode;
  readonly stoppedByStation: Readonly<Record<Station, number>>;
  /** The station whose stopped initiatives the line is showing, if the filters say so. */
  readonly exploredStation: Station | null;
  readonly onExploreStopped: (station: Station) => void;
  /** What to show instead of the rows when there are none. */
  readonly emptyState: ReactNode;
  /** Under the rows, on the same band (the paginator). */
  readonly footer?: ReactNode;
}

interface SortHeaderProps {
  readonly label: string;
  readonly sortKey: PlantaSortKey;
  readonly sort: SortState<PlantaSortKey> | undefined;
  readonly onSortChange: (sort: SortState<PlantaSortKey> | undefined) => void;
}

/** Ascending, descending, then back to the default order. */
function nextSort(key: PlantaSortKey, active: 'asc' | 'desc' | undefined): SortState<PlantaSortKey> | undefined {
  if (active === 'desc') return undefined;
  return { key, direction: active === 'asc' ? 'desc' : 'asc' };
}

const DIRECTION = { asc: { arrow: '↑', name: 'ascendente' }, desc: { arrow: '↓', name: 'descendente' } };

function SortHeader({ label, sortKey, sort, onSortChange }: SortHeaderProps): ReactElement {
  const active = sort?.key === sortKey ? sort.direction : undefined;
  return (
    <button
      type="button"
      className={active ? `${styles.sort} ${styles.sortActive}` : styles.sort}
      aria-label={active ? `Ordenar por ${label}: ${DIRECTION[active].name}` : `Ordenar por ${label}`}
      onClick={() => onSortChange(nextSort(sortKey, active))}
    >
      {label}
      <span aria-hidden="true">{active ? DIRECTION[active].arrow : '↕'}</span>
    </button>
  );
}

function progressLabel(feature: FeatureLineDto): string {
  const { done, total, stopped } = feature.progress;
  if (total === 0) return 'Sin órdenes activas';
  const base = `${done}/${total}`;
  return stopped > 0 ? `${base} · ${stopped} ${stopped === 1 ? 'parada' : 'paradas'}` : base;
}

/** A BC names its PRD/FR; a PRD names the BCs it hangs from. */
function related({ feature, parentIds }: PlantaRow): { readonly ids: readonly string[]; readonly relation: string; readonly none: string } {
  if (feature.kind === 'BC') return { ids: feature.children.map((child) => child.id), relation: 'incluye', none: 'sin PRD/FR todavía' };
  return { ids: parentIds, relation: 'parte de', none: 'sin caso de negocio' };
}

/**
 * The row's accessible name replaces the link's content, so it says all of it: the stop (never by color alone,
 * WCAG 1.4.1) and the related ids.
 */
function rowName(row: PlantaRow): string {
  const { feature } = row;
  const { ids, relation, none } = related(row);
  const stop = feature.andonStation === undefined ? [] : [`línea detenida en ${STATION_META[feature.andonStation].label}`];
  const links = ids.length > 0 ? `${relation} ${ids.join(', ')}` : none;
  return [`${feature.id} ${feature.title}`, `estación ${STATION_META[lineStation(feature)].label}`, ...stop, links].join(', ');
}

function markerTone(feature: FeatureLineDto): string {
  if (feature.andonStation !== undefined) return styles.toneAndon!;
  return feature.station === 'entregado' ? styles.toneDone! : styles.toneCurrent!;
}

interface StationHeadProps {
  readonly station: Station;
  readonly stopped: number;
  readonly explored: boolean;
  readonly selected: boolean;
  readonly onToggle: (station: Station) => void;
  readonly onExplore: (station: Station) => void;
}

/** The station name filters by station; its count of stopped initiatives narrows to them (FR-090). */
function StationHead({ station, stopped, explored, selected, onToggle, onExplore }: StationHeadProps): ReactElement {
  const { label, help } = STATION_META[station];
  const word = stopped === 1 ? 'detenida' : 'detenidas';
  const counted = `${stopped} ${word}`;
  return (
    <span className={stopped > 0 ? `${styles.station} ${styles.stationStopped}` : styles.station}>
      <Tooltip text={help} tone="onDark" pressed={selected} onClick={() => onToggle(station)}>
        {label}
      </Tooltip>
      {stopped > 0 ? (
        <button
          type="button"
          className={styles.count}
          aria-current={explored ? 'true' : undefined}
          aria-label={`${counted} en ${label}: filtrar la línea de detenidas`}
          onClick={() => onExplore(station)}
        >
          <span aria-hidden="true" className={styles.countDot} />
          <span className={styles.countText}>
            <span>{stopped}</span> <span className={styles.countWord}>{word}</span>
          </span>
        </button>
      ) : null}
    </span>
  );
}

interface RailRowProps extends Pick<PlantaRailProps, 'orgSlug' | 'projectSlug' | 'openOrdersId' | 'onToggleOrders'> {
  readonly row: PlantaRow;
}

function RailRow({ row, orgSlug, projectSlug, openOrdersId, onToggleOrders }: RailRowProps): ReactElement {
  const { feature } = row;
  const station = lineStation(feature);
  const current = STATIONS.indexOf(station);
  // A stop can be ahead of the work: what was never reached is not drawn as done.
  const reached = STATIONS.indexOf(feature.station);
  const meta = STATION_META[station];

  const progress = progressLabel(feature);
  const { ids, none } = related(row);
  const stopped = row.stoppedBy ?? feature;

  return (
    <li className={`${styles.grid} ${styles.row}`}>
      <Link to={`/o/${orgSlug}/p/${projectSlug}/arbol/${feature.id}`} className={styles.lead} aria-label={rowName(row)}>
        <span className={`id ${styles.rowId}`}>{feature.id}</span>
        <span className={styles.text}>
          <span className={styles.rowTitle}>{feature.title}</span>
          <span className={styles.secondary}>{ids.join(' · ') || none}</span>
        </span>
      </Link>
      <span aria-hidden="true" className={styles.badge}>
        {meta.label}
      </span>
      {STATIONS.map((station, index) => (
        <span key={station} className={index === current ? `${styles.cell} ${styles.current} ${markerTone(feature)}` : styles.cell}>
          {index < current && index <= reached ? <span aria-hidden="true" className={styles.done} /> : null}
          {index === current ? <span aria-hidden="true" className={styles.marker} /> : null}
        </span>
      ))}
      <span className={styles.progress}>
        <button
          type="button"
          className={styles.orders}
          aria-expanded={openOrdersId === feature.id}
          aria-controls={ordersPanelId(feature.id)}
          aria-label={`${feature.id} ${feature.title}: ver órdenes (${progress})`}
          onClick={() => onToggleOrders(feature)}
        >
          <span className="num">{progress}</span>
        </button>
      </span>
      <span className={styles.stopCell}>
        {feature.andonStation === undefined ? null : (
          <Link
            to={`/o/${orgSlug}/p/${projectSlug}/drift?feature=${encodeURIComponent(stopped.id)}`}
            className={styles.stop}
            aria-label={`${stopped.id} ${stopped.title}, línea detenida en ${STATION_META[feature.andonStation].label}. Ver drift.`}
          >
            detenida en {STATION_META[feature.andonStation].label}
          </Link>
        )}
      </span>
    </li>
  );
}

export function PlantaRail(props: PlantaRailProps): ReactElement {
  const { rows, sort, onSortChange, selectedStations, onToggleStation, stationFilter, stoppedFilter, emptyState } = props;
  const sorting = { sort, onSortChange };

  return (
    <div className={styles.rail}>
      <div role="group" aria-label="Ordenar y filtrar" className={`${styles.grid} ${styles.controls}`}>
        <span className={styles.controlsLabel}>Ordenar</span>
        <span className={`${styles.column} ${styles.headId}`}>
          <SortHeader label="Id" sortKey="id" {...sorting} />
        </span>
        <span className={`${styles.column} ${styles.headTitle}`}>
          <SortHeader label="Iniciativa" sortKey="iniciativa" {...sorting} />
        </span>
        <span className={`${styles.column} ${styles.headStation}`}>
          <SortHeader label="Estación" sortKey="estacion" {...sorting} />
          {stationFilter}
        </span>
        {STATIONS.map((station) => (
          <StationHead
            key={station}
            station={station}
            stopped={props.stoppedByStation[station]}
            explored={props.exploredStation === station}
            selected={selectedStations.includes(station)}
            onToggle={onToggleStation}
            onExplore={props.onExploreStopped}
          />
        ))}
        <span className={`${styles.column} ${styles.headProgress}`}>
          <SortHeader label="Avance" sortKey="avance" {...sorting} />
        </span>
        <span className={`${styles.column} ${styles.headStopped}`}>
          <SortHeader label="Detenida" sortKey="detenida" {...sorting} />
          {stoppedFilter}
        </span>
      </div>

      {rows.length === 0 ? (
        emptyState
      ) : (
        // `list-style: none` drops the list semantics in some screen readers; the role keeps them.
        <ul role="list" aria-label="Iniciativas" className={styles.rows}>
          {rows.map((row) => (
            <RailRow key={row.feature.id} row={row} {...props} />
          ))}
        </ul>
      )}
      {props.footer}
    </div>
  );
}
