import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactElement } from 'react';
import { CheckboxField } from '../CheckboxField/CheckboxField';
import styles from './ColumnFilter.module.css';
import { commonMessages } from '../common.messages.js';
import { localeTag } from '../../i18n/format.js';

export interface ColumnFilterOption {
  readonly value: string;
  readonly label: string;
  readonly count: number;
}

export interface ColumnFilterProps {
  /** The name of the filtered column, e.g. "Estación". */
  readonly label: string;
  readonly options: readonly ColumnFilterOption[];
  readonly selected: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  /** Makes it a single choice: radios, with this option first to choose none. */
  readonly allLabel?: string;
}

/** A click on one of these moves the focus there itself, so the filter must not take it back. */
const FOCUSABLE = 'a[href], button, input, select, textarea, label, [tabindex]:not([tabindex="-1"])';

function accessibleName(label: string, options: readonly ColumnFilterOption[], selected: readonly string[]): string {
  const base = commonMessages().filterBy(label.toLocaleLowerCase(localeTag()));
  const active = options.filter((option) => selected.includes(option.value)).map((option) => option.label);
  return active.length > 0 ? `${base}: ${active.join(', ')}` : base;
}

/** The next selection, in option order; the received one is left untouched. */
function toggled(options: readonly ColumnFilterOption[], selected: readonly string[], value: string): readonly string[] {
  return options
    .map((option) => option.value)
    .filter((candidate) => (candidate === value ? !selected.includes(candidate) : selected.includes(candidate)));
}

/**
 * Filter of a table column (SDD-143 D8, canvas `PlantaLegible*.dc.html`): a disclosure button whose name states the
 * active filter, over a panel of checkboxes (or radios, with `allLabel`) with a count each. `Escape` and a click outside
 * close it.
 */
export function ColumnFilter({ label, options, selected, onChange, allLabel }: ColumnFilterProps): ReactElement {
  const [isOpen, setIsOpen] = useState(false);
  const [isAlignedEnd, setIsAlignedEnd] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const hasSelection = selected.length > 0;

  useEffect(() => {
    if (!isOpen) return undefined;

    function handleKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }

    function handleClick(event: MouseEvent): void {
      const target = event.target as Element;
      if (rootRef.current?.contains(target)) return;
      setIsOpen(false);
      if (!target.closest(FOCUSABLE)) triggerRef.current?.focus({ preventScroll: true });
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('click', handleClick, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleClick, true);
    };
  }, [isOpen]);

  // A column near the right edge (375px) would push the panel off screen: hang it from the other side.
  useLayoutEffect(() => {
    if (!isOpen || !panelRef.current) {
      setIsAlignedEnd(false);
      return;
    }
    setIsAlignedEnd(panelRef.current.getBoundingClientRect().right > document.documentElement.clientWidth);
  }, [isOpen]);

  function handleBlur(event: FocusEvent<HTMLDivElement>): void {
    const next = event.relatedTarget;
    if (next && !event.currentTarget.contains(next)) setIsOpen(false);
  }

  return (
    <div ref={rootRef} className={styles.root} onBlur={handleBlur}>
      <button
        ref={triggerRef}
        type="button"
        className={hasSelection ? `${styles.trigger} ${styles.active}` : styles.trigger}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        aria-label={accessibleName(label, options, selected)}
        onClick={() => setIsOpen((open) => !open)}
      >
        {hasSelection ? <span className={styles.badge}>{selected.length}</span> : null}
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {isOpen ? (
        <div
          ref={panelRef}
          id={panelId}
          role={allLabel === undefined ? 'group' : 'radiogroup'}
          aria-label={commonMessages().filterOf(label.toLocaleLowerCase(localeTag()))}
          className={isAlignedEnd ? `${styles.panel} ${styles.panelEnd}` : styles.panel}
        >
          {allLabel === undefined ? null : (
            <label className={styles.radioRow}>
              <input type="radio" name={panelId} checked={selected.length === 0} onChange={() => onChange([])} />
              <span>{allLabel}</span>
            </label>
          )}
          {options.map((option) => {
            const content = (
              <span className={styles.option}>
                <span>{option.label}</span> <span className={styles.count}>{option.count}</span>
              </span>
            );
            return allLabel === undefined ? (
              <CheckboxField
                key={option.value}
                label={content}
                checked={selected.includes(option.value)}
                onChange={() => onChange(toggled(options, selected, option.value))}
              />
            ) : (
              <label key={option.value} className={styles.radioRow}>
                <input type="radio" name={panelId} checked={selected.includes(option.value)} onChange={() => onChange([option.value])} />
                {content}
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
