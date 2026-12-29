import type { KeyboardEvent, ReactElement } from 'react';
import styles from './ToggleChips.module.css';

export interface ToggleChipsProps<T extends string> {
  readonly label: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly value: T | null;
  readonly onChange: (value: T | null) => void;
  /** One is always chosen: radios, moved through with the arrows. */
  readonly radio?: boolean;
}

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Optional single choice: pressing the chosen chip again leaves none chosen. */
export function ToggleChips<T extends string>({ label, options, value, onChange, radio = false }: ToggleChipsProps<T>): ReactElement {
  function move(event: KeyboardEvent<HTMLDivElement>): void {
    const step = STEPS[event.key];
    const chips = Array.from(event.currentTarget.querySelectorAll('button'));
    const at = chips.indexOf(document.activeElement as HTMLButtonElement);
    if (!radio || step === undefined || at < 0) return;
    event.preventDefault();
    // The board takes the arrows to move the view.
    event.stopPropagation();
    const next = (at + step + options.length) % options.length;
    chips[next]!.focus();
    onChange(options[next]!.value);
  }

  return (
    <div role={radio ? 'radiogroup' : 'group'} aria-label={label} className={styles.group} onKeyDown={move}>
      {options.map((option) => {
        const chosen = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={styles.chip}
            {...(radio ? { role: 'radio', 'aria-checked': chosen, tabIndex: chosen ? 0 : -1 } : { 'aria-pressed': chosen })}
            onClick={() => onChange(chosen && !radio ? null : option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
