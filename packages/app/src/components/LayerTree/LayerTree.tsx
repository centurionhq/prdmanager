/**
 * «Capas» (SDD-142 F3-04, WO-954, canvas `Construir-Lienzo-Editar`, state capas): the elements of a screen as
 * a tree, to pick one that is hard to hit. Always open; one row at a time takes the Tab key.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import styles from './LayerTree.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface LayerRow {
  readonly id: string;
  readonly name: string;
  /** From 0. */
  readonly depth: number;
}

export interface LayerTreeProps {
  readonly rows: readonly LayerRow[];
  readonly selected: string | null;
  readonly onSelect: (row: LayerRow) => void;
}

export function LayerTree({ rows, selected, onSelect }: LayerTreeProps): ReactElement {
  const list = useRef<HTMLUListElement>(null);
  const [at, setAt] = useState<string | null>(selected);
  useEffect(() => setAt(selected), [selected]);
  const current = rows.find((row) => row.id === at) ?? rows[0];

  function go(row: LayerRow | undefined): void {
    if (!row) return;
    setAt(row.id);
    list.current?.querySelectorAll<HTMLElement>('[role="treeitem"]')[rows.indexOf(row)]?.focus();
  }

  function keyDown(event: KeyboardEvent, index: number): void {
    const row = rows[index]!;
    const moves: Readonly<Record<string, () => LayerRow | undefined>> = {
      ArrowUp: () => rows[index - 1],
      ArrowDown: () => rows[index + 1],
      Home: () => rows[0],
      End: () => rows.at(-1),
      ArrowLeft: () => rows.slice(0, index).findLast((other) => other.depth < row.depth),
      ArrowRight: () => (rows[index + 1] && rows[index + 1]!.depth > row.depth ? rows[index + 1] : undefined),
    };
    if (Object.hasOwn(moves, event.key)) go(moves[event.key]!());
    else if (event.key === 'Enter' || event.key === ' ') onSelect(row);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <ul ref={list} role="tree" aria-label={canvasMessages().layers} className={styles.tree}>
      {rows.map((row, index) => (
        <li
          key={row.id}
          role="treeitem"
          aria-level={row.depth + 1}
          aria-selected={row.id === selected}
          tabIndex={row === current ? 0 : -1}
          className={styles.row}
          style={{ paddingInlineStart: `calc(var(--space-2) + ${Math.min(row.depth, 8)} * var(--space-3))` }}
          onClick={() => {
            setAt(row.id);
            onSelect(row);
          }}
          onKeyDown={(event) => keyDown(event, index)}
        >
          {row.name}
        </li>
      ))}
    </ul>
  );
}
