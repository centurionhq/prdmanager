import type { ReactElement } from 'react';
import type { PlantaView } from '../../lib/planta-rows.js';
import { Button } from '../Button/Button';
import { FilterChips } from '../FilterChips/FilterChips';
import { SearchField } from '../SearchField/SearchField';
import styles from './PlantaToolbar.module.css';

const VIEW_OPTIONS = [
  { value: 'bc', label: 'BC' },
  { value: 'prd', label: 'PRD' },
];

export interface PlantaToolbarProps {
  readonly view: PlantaView;
  readonly onViewChange: (view: PlantaView) => void;
  readonly history: boolean;
  /** Delivered initiatives the history adds to the current view. */
  readonly historyCount: number;
  readonly onToggleHistory: () => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly count: number;
  readonly total: number;
  /** One sentence per active column filter. */
  readonly activeFilters: readonly string[];
  readonly onClear: () => void;
}

/** The controls above the line (PRD-045 R1/R2/R4/R5, canvas `PlantaRiel*.dc.html`). Presentational. */
export function PlantaToolbar(props: PlantaToolbarProps): ReactElement {
  const { view, history, historyCount, query, count, total, activeFilters } = props;
  const isNarrowed = activeFilters.length > 0 || query !== '';

  return (
    <div className={styles.toolbar}>
      <div className={styles.controls}>
        <FilterChips label="Vista" options={VIEW_OPTIONS} value={view} onChange={(next) => props.onViewChange(next === 'prd' ? 'prd' : 'bc')} />
        <Button className={history ? `${styles.history} ${styles.historyOn}` : styles.history} aria-pressed={history} onClick={props.onToggleHistory}>
          {history ? 'Ocultar historial' : 'Ver historial'} ({historyCount})
        </Button>
        <div className={styles.search}>
          <SearchField label="Buscar por id o título" placeholder="Buscar por id o título" value={query} onChange={props.onQueryChange} />
        </div>
      </div>
      <div className={styles.summary}>
        <span role="status" className="num">{`${count} de ${total} ${total === 1 ? 'iniciativa' : 'iniciativas'}`}</span>
        {activeFilters.length > 0 ? <span className={styles.active}>{activeFilters.join(' · ')}</span> : null}
        {isNarrowed ? (
          <button type="button" className={styles.clear} onClick={props.onClear}>
            Limpiar búsqueda y filtros
          </button>
        ) : null}
      </div>
    </div>
  );
}
