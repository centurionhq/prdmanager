import type { ReactElement } from 'react';
import styles from './ToggleChips.module.css';

export interface ToggleChipsProps<T extends string> {
  readonly label: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly value: T | null;
  readonly onChange: (value: T | null) => void;
}

/** Optional single choice: pressing the chosen chip again leaves none chosen. */
export function ToggleChips<T extends string>({ label, options, value, onChange }: ToggleChipsProps<T>): ReactElement {
  return (
    <div role="group" aria-label={label} className={styles.group}>
      {options.map((option) => (
        <button key={option.value} type="button" className={styles.chip} aria-pressed={option.value === value} onClick={() => onChange(option.value === value ? null : option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
