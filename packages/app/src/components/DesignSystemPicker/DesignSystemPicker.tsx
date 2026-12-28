/**
 * Which design system new designs use (WO-943, canvas `Construir-Diseno-Sistema.dc.html`). It styles the
 * designs only, never Centurion's own interface (PRD-046 R10.8).
 */
import { useState, type ReactElement } from 'react';
import type { DesignSystemSummary } from '../../api/design';
import { Button } from '../Button/Button';
import { SearchField } from '../SearchField/SearchField';
import { ToggleChips } from '../ToggleChips/ToggleChips';
import styles from './DesignSystemPicker.module.css';

export interface DesignSystemPickerProps {
  readonly systems: readonly DesignSystemSummary[];
  readonly activeId: string | null;
  readonly onUse: (id: string) => void;
  readonly disabledReason?: string | null;
}

export function DesignSystemPicker({ systems, activeId, onUse, disabledReason = null }: DesignSystemPickerProps): ReactElement {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const categories = [...new Set(systems.map((system) => system.category).filter(Boolean))].map((value) => ({ value, label: value }));
  const wanted = query.trim().toLowerCase();
  const shown = systems.filter((system) => (category === null || system.category === category) && system.name.toLowerCase().includes(wanted));

  return (
    <div className={styles.picker}>
      <p className={styles.note}>Con qué estilo se generan los diseños. No cambia la interfaz de Centurion.</p>
      {disabledReason !== null ? <p className={styles.note}>{disabledReason}</p> : null}
      <SearchField label="Buscar design system" placeholder="Buscar design system" value={query} onChange={setQuery} />
      {categories.length > 0 ? <ToggleChips label="Categoría" options={categories} value={category} onChange={setCategory} /> : null}
      {shown.length === 0 ? <p className={styles.note}>Ningún design system coincide</p> : null}
      <ul className={styles.list}>
        {shown.map((system) => (
          <li key={system.id} className={styles.item}>
            <span className={styles.swatches} aria-hidden="true">
              {system.swatches.map((color, index) => (
                <span key={index} className={styles.swatch} style={{ background: color }} />
              ))}
            </span>
            <span className={styles.name}>
              <span>{system.name}</span>
              <span className={styles.meta}>{[system.category, system.theme].filter(Boolean).join(' · ')}</span>
            </span>
            {system.id === activeId ? (
              <span className={styles.active}>En uso</span>
            ) : (
              <Button size="sm" aria-label={`Usar ${system.name}`} disabled={disabledReason !== null} onClick={() => onUse(system.id)}>
                Usar
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
