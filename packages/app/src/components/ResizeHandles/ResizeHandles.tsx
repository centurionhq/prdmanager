/**
 * The four corners around the picked element (SDD-142 F3-05, WO-951, canvas `Construir-Lienzo-Edicion*`).
 * Dragging one changes its width and height; the bottom right one does it with the arrows too.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import type { Box } from '../ElementToolbar/place-toolbar';
import styles from './ResizeHandles.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface ResizeHandlesProps {
  /** The element, in the canvas's pixels. */
  readonly box: Box;
  readonly scale: number;
  /** While the size is being chosen; `null` gives it back. */
  readonly onPreview: (size: Size | null) => void;
  readonly onResize: (size: Size) => void;
}

const CORNERS = [
  { id: 'nw', x: -1, y: -1 },
  { id: 'ne', x: 1, y: -1 },
  { id: 'sw', x: -1, y: 1 },
  { id: 'se', x: 1, y: 1 },
] as const;
const ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const BIG_STEP = 10;

export function ResizeHandles({ box, scale, onPreview, onResize }: ResizeHandlesProps): ReactElement {
  const from = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  /** Chosen with the arrows and not saved yet. */
  const [chosen, setChosen] = useState<Size | null>(null);
  const natural = (): Size => ({ width: Math.round(box.width / scale), height: Math.round(box.height / scale) });
  const sized = (width: number, height: number): Size => ({ width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) });

  function dragged(event: PointerEvent, x: number, y: number): Size | null {
    const start = from.current;
    if (!start) return null;
    const [dx, dy] = [(event.clientX - start.x) / scale, (event.clientY - start.y) / scale];
    return dx === 0 && dy === 0 ? null : sized(start.width + dx * x, start.height + dy * y);
  }

  function keyDown(event: KeyboardEvent): void {
    const arrow = ARROWS[event.key];
    if (arrow) {
      const by = event.shiftKey ? BIG_STEP : 1;
      const base = chosen ?? natural();
      const next = sized(base.width + arrow[0] * by, base.height + arrow[1] * by);
      setChosen(next);
      onPreview(next);
    } else if (event.key === 'Enter' && chosen) save();
    else if (event.key === 'Escape' && chosen) {
      setChosen(null);
      onPreview(null);
    } else return;
    // The board moves with the arrows too, and Escape lets go of the screen.
    event.preventDefault();
    event.stopPropagation();
  }

  function save(): void {
    if (!chosen) return;
    setChosen(null);
    onResize(chosen);
  }

  return (
    <>
      {CORNERS.map(({ id, x, y }) => {
        const keys = id === 'se';
        return (
          <button
            key={id}
            type="button"
            className={`${styles.handle} ${styles[id]}`}
            data-corner={id}
            style={{ left: x < 0 ? box.x : box.x + box.width, top: y < 0 ? box.y : box.y + box.height }}
            tabIndex={keys ? 0 : -1}
            aria-hidden={keys ? undefined : true}
            aria-label={keys ? canvasMessages().resize(natural().width, natural().height) : undefined}
            onKeyDown={keys ? keyDown : undefined}
            onBlur={keys ? save : undefined}
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
            onPointerDown={(event) => {
              event.stopPropagation();
              event.currentTarget.setPointerCapture?.(event.pointerId);
              from.current = { x: event.clientX, y: event.clientY, ...natural() };
            }}
            onPointerMove={(event) => {
              const size = dragged(event, x, y);
              if (size) onPreview(size);
            }}
            onPointerUp={(event) => {
              const size = dragged(event, x, y);
              from.current = null;
              if (size) onResize(size);
            }}
            onPointerCancel={() => {
              from.current = null;
              onPreview(null);
            }}
          />
        );
      })}
    </>
  );
}
