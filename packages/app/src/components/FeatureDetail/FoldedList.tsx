/**
 * A list that never dumps what it has: a few items, and the rest behind a button that says how many there
 * are and opens them a page at a time.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { Button } from '../Button/Button.js';
import styles from './FeatureDetail.module.css';

const PAGE_SIZE = 25;
const DEFAULT_SHOWN = 5;

export interface FoldedListProps<T> {
  readonly items: readonly T[];
  readonly getKey: (item: T) => string;
  readonly children: (item: T) => ReactNode;
  /** What is counted, in singular and plural. */
  readonly noun: readonly [string, string];
  /** How many are drawn before anyone asks. */
  readonly initial?: number;
  readonly className?: string;
}

export function FoldedList<T>({ items, getKey, children, noun, initial = DEFAULT_SHOWN, className = styles.list }: FoldedListProps<T>): ReactElement {
  const [shown, setShown] = useState(initial);
  const hidden = Math.max(items.length - shown, 0);
  const counted = `${hidden} ${hidden === 1 ? noun[0] : noun[1]}`;
  return (
    <>
      {shown > 0 ? (
        <ul className={className}>
          {items.slice(0, shown).map((item) => (
            <li key={getKey(item)}>{children(item)}</li>
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <Button variant="secondary" size="sm" className={styles.fold} onClick={() => setShown(shown + PAGE_SIZE)}>
          {shown > 0 ? `+ ${counted} · abrir` : `${counted} · abrir`}
        </Button>
      ) : null}
    </>
  );
}
