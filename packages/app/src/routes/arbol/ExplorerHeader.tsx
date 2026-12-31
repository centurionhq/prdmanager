/**
 * The state of the recorte: the filters, how many features they let through, and one proportion bar of the
 * whole project (closed / open / without code).
 */
import type { ReactElement } from 'react';
import { Button } from '../../components/Button/Button.js';
import { ProportionBar } from '../../components/FeatureDetail/ProportionBar.js';
import { SearchField } from '../../components/SearchField/SearchField.js';
import { SelectField } from '../../components/SelectField/SelectField.js';
import { arbolMessages } from './arbol.messages.js';
import { DRIFT_FILTERS, STATE_FILTERS, TYPE_FILTERS, type FeatureFilters, type ProjectProportion } from './feature-filters.js';
import styles from './ExplorerHeader.module.css';

export interface ExplorerHeaderProps {
  readonly filters: FeatureFilters;
  readonly onChange: (patch: Partial<FeatureFilters>) => void;
  /** The active recorte in words; empty when nothing is filtered. */
  readonly recorte: readonly string[];
  readonly matchCount: number;
  readonly proportion: ProjectProportion;
  readonly hasDriftData: boolean;
  readonly hasCodeData: boolean;
}

const NO_FILTERS: FeatureFilters = { tipo: null, estado: null, drift: null, q: '', sinCodigo: false };

/** A select whose empty value means «no filter». */
function Choice<T extends string>({ label, all, value, options, onChange }: { readonly label: string; readonly all: string; readonly value: T | null; readonly options: readonly (readonly [T, string])[]; readonly onChange: (value: T | null) => void }): ReactElement {
  return (
    <div className={styles.field}>
      <SelectField
        label={label}
        value={value ?? ''}
        options={[{ value: '', label: all }, ...options.map(([option, text]) => ({ value: option, label: text }))]}
        onChange={(next) => onChange(options.find(([option]) => option === next)?.[0] ?? null)}
      />
    </div>
  );
}

function Proportion({ total, closed, open, withoutCode }: ProjectProportion): ReactElement {
  return (
    <div className={styles.proportion}>
      <ProportionBar
        total={total}
        segments={[
          { tone: 'closed', value: closed },
          { tone: 'open', value: open },
          { tone: 'missing', value: withoutCode ?? 0 },
        ]}
      />
      <p className={styles.note}>{arbolMessages().projectLine(total, closed, open, withoutCode)}</p>
    </div>
  );
}

export function ExplorerHeader({ filters, onChange, recorte, matchCount, proportion, hasDriftData, hasCodeData }: ExplorerHeaderProps): ReactElement {
  const t = arbolMessages();
  return (
    <>
      <form className={styles.filters} aria-label={t.filtersLabel} onSubmit={(event) => event.preventDefault()}>
        <Choice label={t.typeLabel} all={t.allTypes} value={filters.tipo} options={TYPE_FILTERS.map((kind) => [kind, kind] as const)} onChange={(tipo) => onChange({ tipo })} />
        <Choice label={t.stateLabel} all={t.allStates} value={filters.estado} options={STATE_FILTERS.map((state) => [state, t.states[state]] as const)} onChange={(estado) => onChange({ estado })} />
        {hasDriftData ? <Choice label={t.driftLabel} all={t.allDrift} value={filters.drift} options={DRIFT_FILTERS.map((drift) => [drift, t.drifts[drift]] as const)} onChange={(drift) => onChange({ drift })} /> : null}
        {hasCodeData ? <Choice label={t.codeLabel} all={t.allCode} value={filters.sinCodigo ? '1' : null} options={[['1', t.withoutCode]]} onChange={(value) => onChange({ sinCodigo: value === '1' })} /> : null}
        <div className={styles.search}>
          <SearchField label={t.search} hideLabel={false} value={filters.q} onChange={(q) => onChange({ q })} placeholder={t.searchPlaceholder} />
        </div>
        <Button variant="secondary" disabled={recorte.length === 0} onClick={() => onChange(NO_FILTERS)}>
          {t.removeFilters}
        </Button>
      </form>
      <p role="status" className={styles.note}>
        {t.activeView} <strong>{recorte.length > 0 ? recorte.join(t.and) : t.noFilters}</strong> · <strong>{t.features(matchCount)}</strong>.
      </p>
      <Proportion {...proportion} />
    </>
  );
}
