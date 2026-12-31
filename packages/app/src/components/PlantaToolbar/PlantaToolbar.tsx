import { useRef, type ReactElement, type Ref } from 'react';
import type { PlantaView } from '../../lib/planta-rows.js';
import { Button } from '../Button/Button';
import { FilterChips } from '../FilterChips/FilterChips';
import { SearchField } from '../SearchField/SearchField';
import styles from './PlantaToolbar.module.css';
import { plantaLineMessages } from '../../lib/planta-line.messages.js';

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
  /** Where focus lands when a control outside the toolbar unmounts itself. */
  readonly statusRef?: Ref<HTMLSpanElement>;
  readonly historyRef?: Ref<HTMLButtonElement>;
}

/** The controls above the line (PRD-045 R1/R2/R4/R5, canvas `PlantaRiel*.dc.html`). Presentational. */
export function PlantaToolbar(props: PlantaToolbarProps): ReactElement {
  const { view, history, historyCount, query, count, total, activeFilters } = props;
  const t = plantaLineMessages();
  const isNarrowed = activeFilters.length > 0 || query !== '';
  const ownStatusRef = useRef<HTMLSpanElement | null>(null);
  const setStatus = (element: HTMLSpanElement | null): void => {
    ownStatusRef.current = element;
    if (typeof props.statusRef === 'function') props.statusRef(element);
    else if (props.statusRef) props.statusRef.current = element;
  };
  // The button unmounts with the filters it clears: hand its focus to the count first.
  const clear = (): void => {
    ownStatusRef.current?.focus({ preventScroll: true });
    props.onClear();
  };

  return (
    <div className={styles.toolbar}>
      <div className={styles.controls}>
        <FilterChips label={t.toolbar.view} options={VIEW_OPTIONS} value={view} onChange={(next) => props.onViewChange(next === 'prd' ? 'prd' : 'bc')} />
        <Button ref={props.historyRef} className={history ? `${styles.history} ${styles.historyOn}` : styles.history} aria-pressed={history} onClick={props.onToggleHistory}>
          {history ? t.line.hideHistory : t.line.showHistory} ({historyCount})
        </Button>
        <div className={styles.search}>
          <SearchField label={t.toolbar.search} placeholder={t.toolbar.search} value={query} onChange={props.onQueryChange} />
        </div>
      </div>
      <div className={styles.summary}>
        <span ref={setStatus} tabIndex={-1} role="status" className={`num ${styles.count}`}>{t.toolbar.count(count, total)}</span>
        {activeFilters.length > 0 ? <span className={styles.active}>{activeFilters.join(' · ')}</span> : null}
        {isNarrowed ? (
          <button type="button" className={styles.clear} onClick={clear}>
            {t.line.clear}
          </button>
        ) : null}
      </div>
    </div>
  );
}
