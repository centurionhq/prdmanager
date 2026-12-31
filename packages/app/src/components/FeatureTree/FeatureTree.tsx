/**
 * The Árbol's left-hand ARIA tree (SDD-187): BC → PRD → FR, one indent per level, each row saying its type,
 * whole title, id, state, code and drift. Arrows, Home/End and expand/collapse work as in any tree view;
 * only the path to the selected row starts open.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import type { TreeNode } from '@prdm/core';
import { arbolMessages } from '../../routes/arbol/arbol.messages.js';
import { MarkdownInline } from '../MarkdownInline.js';
import { CodeMark, codePresence, DriftMark, FeatureState, KindTag } from './FeatureMarks.js';
import styles from './FeatureTree.module.css';

const MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

interface VisibleRow {
  readonly node: TreeNode;
  readonly depth: number;
  readonly parentRef: string | null;
  readonly setSize: number;
  readonly posInSet: number;
}

function flattenVisible(nodes: readonly TreeNode[], expanded: ReadonlySet<string>, depth = 0, parentRef: string | null = null): readonly VisibleRow[] {
  return nodes.flatMap((node, index) => {
    const row: VisibleRow = { node, depth, parentRef, setSize: nodes.length, posInSet: index + 1 };
    return expanded.has(node.ref) ? [row, ...flattenVisible(node.children, expanded, depth + 1, node.ref)] : [row];
  });
}

function expandableRefs(nodes: readonly TreeNode[]): readonly string[] {
  return nodes.flatMap((node) => (node.children.length > 0 ? [node.ref, ...expandableRefs(node.children)] : []));
}

/** The ancestors of `ref`, or `null` when it is not in these nodes. */
function pathTo(nodes: readonly TreeNode[], ref: string): readonly string[] | null {
  for (const node of nodes) {
    if (node.ref === ref) return [];
    const below = pathTo(node.children, ref);
    if (below) return [node.ref, ...below];
  }
  return null;
}

interface TreeMove {
  readonly focus?: string;
  readonly toggle?: string;
}

function keyboardMove(key: string, focusedRef: string, rows: readonly VisibleRow[], expanded: ReadonlySet<string>): TreeMove {
  const index = rows.findIndex((row) => row.node.ref === focusedRef);
  const row = rows[index];
  if (!row) return {};
  if (key === 'ArrowDown') return { focus: rows[index + 1]?.node.ref };
  if (key === 'ArrowUp') return { focus: rows[index - 1]?.node.ref };
  if (key === 'Home') return { focus: rows[0]?.node.ref };
  if (key === 'End') return { focus: rows[rows.length - 1]?.node.ref };
  if (key === 'ArrowRight') {
    if (row.node.children.length === 0) return {};
    return expanded.has(focusedRef) ? { focus: row.node.children[0]?.ref } : { toggle: focusedRef };
  }
  return expanded.has(focusedRef) && row.node.children.length > 0 ? { toggle: focusedRef } : { focus: row.parentRef ?? undefined };
}

function toggled(set: ReadonlySet<string>, ref: string): ReadonlySet<string> {
  return set.has(ref) ? new Set([...set].filter((other) => other !== ref)) : new Set([...set, ref]);
}

export interface FeatureTreeProps {
  readonly forest: readonly TreeNode[];
  readonly selectedRef: string;
  readonly driftRefs: ReadonlySet<string>;
  /** The features without code; `null` when the server does not say, and then no row says anything. */
  readonly orphanRefs: ReadonlySet<string> | null;
  /** Bumping this collapses every row ("Contraer todo"). */
  readonly collapseSignal: number;
  /** Everything open: what a filtered tree shows. */
  readonly expandAll?: boolean;
  readonly label?: string;
  readonly onSelect: (ref: string) => void;
}

export function FeatureTree({ forest, selectedRef, driftRefs, orphanRefs, collapseSignal, expandAll = false, label = arbolMessages().title, onSelect }: FeatureTreeProps): ReactElement {
  const initiallyOpen = (): ReadonlySet<string> => new Set(expandAll ? expandableRefs(forest) : (pathTo(forest, selectedRef) ?? []));
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(initiallyOpen);
  const [focusedRef, setFocusedRef] = useState(selectedRef);
  const treeRef = useRef<HTMLDivElement>(null);
  // Compared by value, not "is it the first run": StrictMode runs effects twice on mount.
  const shown = useRef({ forest, expandAll, collapseSignal });

  useEffect(() => {
    if (shown.current.forest === forest && shown.current.expandAll === expandAll) return;
    shown.current = { ...shown.current, forest, expandAll };
    setExpanded(initiallyOpen());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new selection is handled below, keeping what is open.
  }, [forest, expandAll]);

  useEffect(() => {
    if (shown.current.collapseSignal === collapseSignal) return;
    shown.current = { ...shown.current, collapseSignal };
    setExpanded(new Set());
  }, [collapseSignal]);

  useEffect(() => {
    setFocusedRef(selectedRef);
    const path = pathTo(forest, selectedRef);
    if (path?.length) setExpanded((open) => new Set([...open, ...path]));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new selection opens its path.
  }, [selectedRef]);

  // Focus follows the keyboard, but never gets pulled into the tree from a search box or a link.
  useEffect(() => {
    if (!treeRef.current?.contains(document.activeElement)) return;
    treeRef.current.querySelector<HTMLDivElement>(`[data-ref="${CSS.escape(focusedRef)}"]`)?.focus();
  }, [focusedRef]);

  const rows = useMemo(() => flattenVisible(forest, expanded), [forest, expanded]);
  const tabbableRef = rows.some((row) => row.node.ref === focusedRef) ? focusedRef : rows[0]?.node.ref;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (tabbableRef) onSelect(tabbableRef);
      return;
    }
    if (!MOVE_KEYS.has(event.key)) return;
    event.preventDefault();
    const move = keyboardMove(event.key, tabbableRef ?? '', rows, expanded);
    if (move.toggle) setExpanded(toggled(expanded, move.toggle));
    if (move.focus) setFocusedRef(move.focus);
  }

  function handleChevron(event: MouseEvent, ref: string): void {
    event.stopPropagation();
    setExpanded(toggled(expanded, ref));
  }

  return (
    <div ref={treeRef} role="tree" aria-label={label} onKeyDown={handleKeyDown} className={styles.tree}>
      {rows.map(({ node, depth, setSize, posInSet }) => {
        const hasChildren = node.children.length > 0;
        const isOpen = expanded.has(node.ref);
        return (
          <div
            key={node.ref}
            data-ref={node.ref}
            role="treeitem"
            tabIndex={node.ref === tabbableRef ? 0 : -1}
            aria-selected={node.ref === selectedRef}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-level={depth + 1}
            aria-setsize={setSize}
            aria-posinset={posInSet}
            onClick={() => onSelect(node.ref)}
            onFocus={() => setFocusedRef(node.ref)}
            className={styles.row}
          >
            <span aria-hidden="true" data-branch={hasChildren || undefined} className={styles.chevron} onClick={hasChildren ? (event) => handleChevron(event, node.ref) : undefined}>
              {hasChildren ? (isOpen ? '−' : '+') : ''}
            </span>
            <KindTag kind={node.kind ?? '?'} />
            <span className={styles.text}>
              <span className={styles.title}>
                <MarkdownInline text={node.title} />
              </span>
              <span className={styles.foot}>
                <span className={`id ${styles.id}`}>{node.ref}</span>
                <FeatureState status={node.status} />
                <CodeMark hasCode={codePresence(node.ref, node.kind, orphanRefs)} />
                {driftRefs.has(node.ref) ? <DriftMark /> : null}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
