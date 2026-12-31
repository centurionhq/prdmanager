/**
 * The grip that reorders the picked element among its siblings (SDD-142 F3-05, WO-951, canvas
 * `Construir-Pendientes`, states 06 and 07): dragged, a line marks where it would stay; pressed, or with the
 * arrows, the same is done with buttons. There is no free position.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { Button } from '../Button/Button';
import type { Box } from '../ElementToolbar/place-toolbar';
import styles from './MoveHandle.module.css';
import { canvasMessages } from '../canvas.messages.js';
import { commonMessages } from '../common.messages.js';

export interface MoveSibling {
  /** As it is said: «la tabla». */
  readonly name: string;
  /** In the canvas's pixels, when the screen has said where it is. */
  readonly box: Box | undefined;
}

export interface MoveHandleProps {
  /** The element, as it is said. */
  readonly name: string;
  readonly box: Box;
  /** Its siblings in order, without itself. */
  readonly others: readonly MoveSibling[];
  /** How many of them come before it. */
  readonly at: number;
  /** How many of them are to come before it. */
  readonly onMove: (at: number) => void;
}

/** Less than this is a press, not a drag. */
const DRAG_MIN = 4;
const BACK = new Set(['ArrowUp', 'ArrowLeft']);
const ON = new Set(['ArrowDown', 'ArrowRight']);

const center = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** Siblings side by side are ordered across, the rest downwards. */
function acrossOf(box: Box, others: readonly MoveSibling[]): boolean {
  return others.length > 0 && others.every((other) => other.box && Math.abs(center(other.box).y - center(box).y) < box.height / 2);
}

export function moveLabel(others: readonly MoveSibling[], at: number): string {
  return at === 0 ? canvasMessages().before(others[0]!.name) : canvasMessages().after(others[at - 1]!.name);
}

export function MoveHandle({ name, box, others, at, onMove }: MoveHandleProps): ReactElement {
  const from = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  /** Where it would stay, while it is being chosen. */
  const [chosen, setChosen] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const across = acrossOf(box, others);
  const t = canvasMessages();

  function giveUp(): void {
    from.current = null;
    setDragging(false);
    setChosen(null);
  }

  function under(event: PointerEvent): number {
    const start = from.current!;
    const axis = across ? 'x' : 'y';
    const here = center(box)[axis] + (across ? event.clientX - start.x : event.clientY - start.y);
    const index = others.findIndex((other) => other.box !== undefined && center(other.box)[axis] > here);
    return index === -1 ? others.length : index;
  }

  const step = (by: number): void => setChosen((now) => Math.min(others.length, Math.max(0, (now ?? at) + by)));

  function save(): void {
    setChosen(null);
    if (chosen !== null && chosen !== at) onMove(chosen);
  }

  function keyDown(event: KeyboardEvent): void {
    if (BACK.has(event.key)) step(-1);
    else if (ON.has(event.key)) step(1);
    else if (event.key === 'Enter' && chosen !== null) save();
    else if (event.key === 'Escape' && chosen !== null) giveUp();
    else return;
    // The board moves with the arrows too, and Escape lets go of the screen.
    event.preventDefault();
    event.stopPropagation();
  }

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  const next = chosen === null || chosen === 0 ? others[0]?.box : others[chosen - 1]?.box;
  const line =
    chosen === null || chosen === at || !next
      ? null
      : across
        ? { left: chosen === 0 ? next.x - 4 : next.x + next.width + 2, top: next.y, width: 3, height: next.height }
        : { left: next.x, top: chosen === 0 ? next.y - 4 : next.y + next.height + 2, width: next.width, height: 3 };

  return (
    <>
      <button
        type="button"
        className={styles.grip}
        style={{ left: box.x, top: box.y + box.height / 2 }}
        aria-label={t.moveElement(name)}
        onKeyDown={keyDown}
        // Activated with neither a pointer nor a key press of its own, as screen readers do.
        onClick={(event) => event.detail === 0 && chosen === null && setChosen(at)}
        onMouseDown={stop}
        onTouchStart={stop}
        onPointerDown={(event) => {
          event.stopPropagation();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          from.current = { x: event.clientX, y: event.clientY, dragged: false };
        }}
        onPointerMove={(event) => {
          const start = from.current;
          if (!start || (!start.dragged && Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_MIN)) return;
          start.dragged = true;
          setDragging(true);
          setChosen(under(event));
        }}
        onPointerUp={(event) => {
          const start = from.current;
          if (!start) return;
          const target = start.dragged ? under(event) : null;
          from.current = null;
          setDragging(false);
          // A press opens the buttons.
          if (target === null) return setChosen(at);
          setChosen(null);
          if (target !== at) onMove(target);
        }}
        onPointerCancel={giveUp}
      >
        <span aria-hidden="true">⠿</span>
      </button>
      {line ? <span aria-hidden="true" className={styles.line} style={line} /> : null}
      {chosen !== null ? (
        <div role="group" aria-label={t.moving(name)} className={styles.bar} onMouseDown={stop} onTouchStart={stop} onPointerDown={stop}>
          <p role="status" className={styles.where}>
            {chosen === at ? t.whereItIs : moveLabel(others, chosen)}
          </p>
          {dragging ? (
            <p className={styles.where}>{t.dropToSave}</p>
          ) : (
            <>
              <Button size="sm" disabled={chosen === 0} onClick={() => step(-1)}>
                {t.raise}
              </Button>
              <Button size="sm" disabled={chosen === others.length} onClick={() => step(1)}>
                {t.lower}
              </Button>
              <Button size="sm" variant="primary" disabled={chosen === at} onClick={save}>
                {t.save}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setChosen(null)}>
                {commonMessages().cancel}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}
