/**
 * A color of the design, tokens first (SDD-142 F3-07, WO-953, canvas `Construir-Lienzo-Edicion*`, states 03 and
 * 12): swatches, and under them which token is in use, or that the color is none of them.
 */
import { useId, type ReactElement } from 'react';
import styles from './TokenPicker.module.css';

export interface TokenOption {
  readonly id: string;
  /** Its accessible name: the token's, or the color's. */
  readonly label: string;
  /** A color to paint the swatch with, as a plain literal. */
  readonly swatch: string;
}

export interface TokenPickerProps {
  readonly label: string;
  readonly options: readonly TokenOption[];
  readonly selected: string | null;
  readonly note?: { readonly text: string; readonly off?: boolean } | null;
  readonly disabled?: boolean;
  readonly onSelect: (id: string) => void;
}

export function TokenPicker({ label, options, selected, note = null, disabled = false, onSelect }: TokenPickerProps): ReactElement {
  const name = useId();
  return (
    <div role="group" aria-labelledby={name} className={styles.picker}>
      <span id={name} className={styles.label}>
        {label}
      </span>
      <div className={styles.swatches}>
        {options.map((option) => (
          <button key={option.id} type="button" className={styles.swatch} aria-label={option.label} title={option.label} aria-pressed={option.id === selected} disabled={disabled} onClick={() => onSelect(option.id)}>
            <svg aria-hidden="true" viewBox="0 0 30 30">
              <rect width="30" height="30" fill={option.swatch} />
            </svg>
          </button>
        ))}
      </div>
      {note ? <span className={note.off ? styles.off : styles.note}>{note.text}</span> : null}
    </div>
  );
}
