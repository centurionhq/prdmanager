/**
 * The Árbol de features' left-hand ARIA tree (WO-461, SDD-029; approved canvas:
 * `design/centurion-factory/canvas/Arbol.dc.html`), extracted out of `ProjectGraph.tsx` as its own
 * design-system component now that it's the screen's only real reusable piece -- same pattern `PlantaRail`
 * set in SDD-024. Keyboard navigation (arrows, Home/End, expand/collapse) is unchanged from the original
 * inline implementation; only the markup moved, from inline styles to this module's CSS classes.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react';
import type { TreeNode } from '@prdm/core';
import { toPlainTitle } from '../../lib/wo-title.js';
import { MarkdownInline } from '../MarkdownInline.js';
import { arbolMessages } from '../../routes/arbol/arbol.messages.js';
import styles from './FeatureTree.module.css';

const MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** WO-751 (T3): la sangría del árbol topea a cuatro niveles (48 px); `aria-level` conserva el nivel real. */
const MAX_INDENT_LEVELS = 4;

interface VisibleRow {
  readonly node: TreeNode;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly setSize: number;
  readonly posInSet: number;
}

function flattenVisible(nodes: readonly TreeNode[], expanded: ReadonlySet<string>, depth = 0): readonly VisibleRow[] {
  return nodes.flatMap((node, index) => {
    const row: VisibleRow = { node, depth, hasChildren: node.children.length > 0, setSize: nodes.length, posInSet: index + 1 };
    const isExpanded = node.children.length === 0 || expanded.has(node.ref);
    return isExpanded ? [row, ...flattenVisible(node.children, expanded, depth + 1)] : [row];
  });
}

function collectExpandableRefs(nodes: readonly TreeNode[]): readonly string[] {
  return nodes.flatMap((node) => (node.children.length > 0 ? [node.ref, ...collectExpandableRefs(node.children)] : []));
}

function buildParentIndex(nodes: readonly TreeNode[], parentRef: string | undefined, index: Map<string, string | undefined>): void {
  for (const node of nodes) {
    index.set(node.ref, parentRef);
    buildParentIndex(node.children, node.ref, index);
  }
}

interface TreeKeyboardMove {
  readonly nextFocusedRef: string;
  readonly nextExpanded?: ReadonlySet<string>;
}

function applyTreeKeyboardMove(key: string, focusedRef: string, forest: readonly TreeNode[], expanded: ReadonlySet<string>): TreeKeyboardMove | undefined {
  const rows = flattenVisible(forest, expanded);
  const refs = rows.map((row) => row.node.ref);
  const index = refs.indexOf(focusedRef);
  if (index === -1) return undefined;

  if (key === 'ArrowDown') return refs[index + 1] ? { nextFocusedRef: refs[index + 1]! } : undefined;
  if (key === 'ArrowUp') return refs[index - 1] ? { nextFocusedRef: refs[index - 1]! } : undefined;
  if (key === 'Home') return refs[0] ? { nextFocusedRef: refs[0]! } : undefined;
  if (key === 'End') return refs[refs.length - 1] ? { nextFocusedRef: refs[refs.length - 1]! } : undefined;

  if (key === 'ArrowRight') {
    const row = rows[index];
    if (!row?.hasChildren) return undefined;
    if (!expanded.has(focusedRef)) return { nextFocusedRef: focusedRef, nextExpanded: new Set([...expanded, focusedRef]) };
    const firstChildRef = row.node.children[0]?.ref;
    return firstChildRef ? { nextFocusedRef: firstChildRef } : undefined;
  }

  if (key === 'ArrowLeft') {
    if (expanded.has(focusedRef)) {
      const next = new Set(expanded);
      next.delete(focusedRef);
      return { nextFocusedRef: focusedRef, nextExpanded: next };
    }
    const parents = new Map<string, string | undefined>();
    buildParentIndex(forest, undefined, parents);
    const parentRef = parents.get(focusedRef);
    return parentRef ? { nextFocusedRef: parentRef } : undefined;
  }

  return undefined;
}

export interface FeatureTreeProps {
  readonly forest: readonly TreeNode[];
  readonly selectedRef: string;
  readonly driftRefs: ReadonlySet<string>;
  /** SDD-079 D5: las filas huérfanas llevan el badge «Sin código». */
  readonly orphanRefs: ReadonlySet<string>;
  /** Bumping this collapses every expandable row -- WO-457's "Contraer todo". */
  readonly collapseSignal: number;
  readonly onSelect: (ref: string) => void;
}

/** Keyboard-navigable ARIA tree (`role="tree"`/`"treeitem"`) of a project's features. Closed features are
 * dimmed unless selected; a feature named in `driftRefs` gets the canvas's yellow drift dot, and one named
 * in `orphanRefs` gets the «Sin código» badge. */
export function FeatureTree({ forest, selectedRef, driftRefs, orphanRefs, collapseSignal, onSelect }: FeatureTreeProps): ReactElement {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(collectExpandableRefs(forest)));
  const [focusedRef, setFocusedRef] = useState(selectedRef);
  const treeRef = useRef<HTMLDivElement>(null);
  const isFirstCollapseSignal = useRef(true);
  /** WO-770 (T6): el id del texto plano oculto que describe cada fila tiene que ser único en el documento. */
  const titleIdBase = useId();

  useEffect(() => setFocusedRef(selectedRef), [selectedRef]);

  useEffect(() => {
    if (isFirstCollapseSignal.current) {
      isFirstCollapseSignal.current = false;
      return;
    }
    setExpanded(new Set());
  }, [collapseSignal]);

  // WO-678 (rework del gate WO-679): el bosque cambia sin remount cuando el usuario tipea en el buscador
  // (`?q=`) o prende/apaga el chip «Sin código» (ambos viven en la URL). Recalcular acá la expansión por
  // defecto sobre el bosque nuevo evita que un nodo con hijos que no estaba en el bosque anterior quede
  // colapsado: así «N resultados» del header (SDD-083 D2) sigue siendo el número de filas que se ven.
  // «Contraer todo» (WO-457) no se pisa: el bosque no cambia al apretarlo.
  const isFirstForest = useRef(true);
  useEffect(() => {
    if (isFirstForest.current) {
      isFirstForest.current = false;
      return;
    }
    setExpanded(new Set(collectExpandableRefs(forest)));
  }, [forest]);

  useEffect(() => {
    treeRef.current?.querySelector<HTMLDivElement>(`[data-ref="${CSS.escape(focusedRef)}"]`)?.focus();
  }, [focusedRef]);

  const rows = useMemo(() => flattenVisible(forest, expanded), [forest, expanded]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect(focusedRef);
      return;
    }
    if (!MOVE_KEYS.has(event.key)) return;
    event.preventDefault();
    const result = applyTreeKeyboardMove(event.key, focusedRef, forest, expanded);
    if (!result) return;
    if (result.nextExpanded) setExpanded(result.nextExpanded);
    setFocusedRef(result.nextFocusedRef);
  }

  return (
    <div ref={treeRef} role="tree" aria-label={arbolMessages().title} onKeyDown={handleKeyDown} className={styles.tree}>
      {rows.map((row) => {
        const isSelected = row.node.ref === selectedRef;
        const isClosed = row.node.status === 'closed';
        const rowClassName = [styles.row, isClosed ? styles.rowClosed : null, isSelected ? styles.rowSelected : null].filter((value): value is string => Boolean(value)).join(' ');
        // WO-751 (SDD-105 D5/T2/T3): el `title` lleva la primera línea en texto plano -- el corte a dos
        // líneas es CSS y el nombre accesible del treeitem sigue entero (D6) -- y la sangría se topea a
        // cuatro niveles sin tocar `aria-level`, que conserva el nivel real.
        // WO-770 (SDD-112 T6): las dos líneas visibles pintan `MarkdownInline`, como el panel, así que el
        // maestro deja de mostrar backticks y asteriscos (FR-024, FR-053). El texto plano completo viaja
        // en el `title` (hover) y además en un texto oculto referenciado por `aria-describedby`: al enfocar
        // la fila con teclado el título completo se anuncia. El texto visible queda fuera del árbol de
        // accesibilidad para no duplicar el nombre. No se usa `Tooltip`: su trigger suma un segundo
        // `tabIndex` por fila y rompería ArrowUp/ArrowDown.
        const plainTitle = toPlainTitle(row.node.title);
        const titleId = `${titleIdBase}-${row.node.ref}`;
        return (
          <div
            key={row.node.ref}
            data-ref={row.node.ref}
            role="treeitem"
            tabIndex={row.node.ref === focusedRef ? 0 : -1}
            aria-selected={isSelected}
            aria-expanded={row.hasChildren ? expanded.has(row.node.ref) : undefined}
            aria-level={row.depth + 1}
            aria-setsize={row.setSize}
            aria-posinset={row.posInSet}
            aria-describedby={titleId}
            onClick={() => onSelect(row.node.ref)}
            onFocus={() => setFocusedRef(row.node.ref)}
            className={rowClassName}
            title={plainTitle}
            style={{ '--depth': Math.min(row.depth, MAX_INDENT_LEVELS) } as CSSProperties}
          >
            <span className={`id ${styles.rowId}`}>{row.node.ref}</span>
            <span className={styles.rowTitle} aria-hidden="true">
              <MarkdownInline text={row.node.title} />
            </span>
            <span id={titleId} className="visually-hidden">
              {plainTitle}
            </span>
            {orphanRefs.has(row.node.ref) ? <span className={styles.orphanBadge}>{arbolMessages().treeOrphan}</span> : null}
            {driftRefs.has(row.node.ref) ? (
              <span className={styles.drift}>
                <span aria-hidden="true" className={styles.driftDot} />
                {/* WO-751 (T4): el punto no es el único portador -- el texto accesible lo acompaña. */}
                <span className="visually-hidden">{arbolMessages().openDrift}</span>
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
