/**
 * The seven-station rail of the Planta (PRD-045, canvas `PlantaRiel.dc.html` / `PlantaRielMobile.dc.html`): a header that
 * sorts and hosts the column filters, over one row per initiative. Desktop and 375px render the same DOM; the difference
 * is CSS only. Presentational: rows arrive already filtered and ordered.
 */
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';
import { STATIONS, type FeatureLineDto, type Station } from '@prdm/contracts';
import type { SortState } from '../../lib/filter-sort.js';
import type { PlantaRow } from '../../lib/planta-rows.js';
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
  readonly onSortChange: (sort: SortState<PlantaSortKey>) => void;
  readonly openOrdersId: string | null;
  readonly onToggleOrders: (feature: FeatureLineDto) => void;
  readonly stationFilter: ReactNode;
  readonly stoppedFilter: ReactNode;
  /** What to show instead of the rows when there are none. */
  readonly emptyState: ReactNode;
}

interface SortHeaderProps {
  readonly label: string;
  readonly sortKey: PlantaSortKey;
  readonly sort: SortState<PlantaSortKey> | undefined;
  readonly onSortChange: (sort: SortState<PlantaSortKey>) => void;
}

const DIRECTION = { asc: { arrow: '↑', name: 'ascendente' }, desc: { arrow: '↓', name: 'descendente' } };

function SortHeader({ label, sortKey, sort, onSortChange }: SortHeaderProps): ReactElement {
  const active = sort?.key === sortKey ? sort.direction : undefined;
  return (
    <button
      type="button"
      className={active ? `${styles.sort} ${styles.sortActive}` : styles.sort}
      aria-label={active ? `Ordenar por ${label}: ${DIRECTION[active].name}` : `Ordenar por ${label}`}
      onClick={() => onSortChange({ key: sortKey, direction: active === 'asc' ? 'desc' : 'asc' })}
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

/** The row's accessible name spells the stopped station out, so the stop never depends on color (WCAG 1.4.1). */
function rowName(feature: FeatureLineDto): string {
  const base = `${feature.id} ${feature.title}, estación ${STATION_META[feature.station].label}`;
  return feature.andonStation === undefined ? base : `${base}, línea detenida en ${STATION_META[feature.andonStation].label}`;
}

/** A BC names its PRD/FR; a PRD names the BCs it hangs from. */
function secondaryLine({ feature, parentIds }: PlantaRow): string {
  if (feature.kind === 'BC') return feature.children.map((child) => child.id).join(' · ') || 'sin PRD/FR todavía';
  return parentIds.join(' · ') || 'sin caso de negocio';
}

function markerTone(feature: FeatureLineDto): string {
  if (feature.andonStation !== undefined) return styles.toneAndon!;
  return feature.station === 'entregado' ? styles.toneDone! : styles.toneCurrent!;
}

interface RailRowProps extends Pick<PlantaRailProps, 'orgSlug' | 'projectSlug' | 'openOrdersId' | 'onToggleOrders'> {
  readonly row: PlantaRow;
}

function RailRow({ row, orgSlug, projectSlug, openOrdersId, onToggleOrders }: RailRowProps): ReactElement {
  const { feature } = row;
  const current = STATIONS.indexOf(feature.station);
  const meta = STATION_META[feature.station];

  const cell = (station: Station, index: number): ReactElement => {
    if (index !== current) {
      return (
        <span key={station} className={styles.cell}>
          {index < current ? <span aria-hidden="true" className={styles.done} /> : null}
        </span>
      );
    }
    return (
      <span key={station} className={`${styles.cell} ${styles.current} ${markerTone(feature)}`}>
        <button
          type="button"
          className={styles.orders}
          aria-expanded={openOrdersId === feature.id}
          aria-controls={ordersPanelId(feature.id)}
          aria-label={`${feature.id} ${feature.title}: ver órdenes`}
          onClick={() => onToggleOrders(feature)}
        >
          <span aria-hidden="true" className={styles.marker} />
          <span className="num">{progressLabel(feature)}</span>
        </button>
      </span>
    );
  };

  return (
    <li className={`${styles.grid} ${styles.row}`}>
      <Link to={`/o/${orgSlug}/p/${projectSlug}/arbol/${feature.id}`} className={styles.lead} aria-label={rowName(feature)}>
        <span className={styles.leadLine}>
          <span className={`id ${styles.rowId}`}>{feature.id}</span>
          <span className={styles.rowTitle}>{feature.title}</span>
        </span>
        {feature.andonStation === undefined ? null : (
          <span className={styles.stop}>detenida en {STATION_META[feature.andonStation].label}</span>
        )}
        <span className={styles.secondary}>{secondaryLine(row)}</span>
      </Link>
      <span aria-hidden="true" className={styles.badge}>
        {meta.label}
      </span>
      {STATIONS.map(cell)}
    </li>
  );
}

export function PlantaRail(props: PlantaRailProps): ReactElement {
  const { rows, sort, onSortChange, stationFilter, stoppedFilter, emptyState } = props;
  const sorting = { sort, onSortChange };

  return (
    <div className={styles.rail}>
      <div role="group" aria-label="Ordenar y filtrar" className={styles.controls}>
        <span className={styles.controlsLabel}>Ordenar</span>
        <SortHeader label="Id" sortKey="id" {...sorting} />
        <SortHeader label="Iniciativa" sortKey="iniciativa" {...sorting} />
        <span className={styles.column}>
          <SortHeader label="Estación" sortKey="estacion" {...sorting} />
          {stationFilter}
        </span>
        <SortHeader label="Avance" sortKey="avance" {...sorting} />
        <span className={styles.column}>
          <SortHeader label="Detenida" sortKey="detenida" {...sorting} />
          {stoppedFilter}
        </span>
      </div>

      <div className={`${styles.grid} ${styles.stations}`}>
        <span />
        {STATIONS.map((station) => (
          <span key={station} className={styles.station}>
            <Tooltip text={STATION_META[station].help} tone="onDark">
              <span>{STATION_META[station].label}</span>
            </Tooltip>
          </span>
        ))}
      </div>

      {rows.length === 0 ? (
        emptyState
      ) : (
        <ul aria-label="Iniciativas" className={styles.rows}>
          {rows.map((row) => (
            <RailRow key={row.feature.id} row={row} {...props} />
          ))}
        </ul>
      )}
    </div>
  );
}
