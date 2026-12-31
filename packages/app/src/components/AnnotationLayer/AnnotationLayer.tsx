/**
 * The surface over the chosen screen in «Anotar» (SDD-142, WO-962, canvas `Construir-Lienzo-Comentar.dc.html`):
 * boxes, arrows and notes, kept in the screen's own pixels. It is drawn by Centurion, outside the frame: the
 * design learns nothing of it.
 */
import { useEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react';
import type { Box } from '../ElementToolbar/place-toolbar';
import styles from './AnnotationLayer.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface AnnotationPoint {
  readonly x: number;
  readonly y: number;
}

export interface AnnotationShape {
  readonly number: number;
  readonly tool: 'rect' | 'arrow' | 'text';
  readonly from: AnnotationPoint;
  readonly to: AnnotationPoint;
  readonly note?: string;
}

export interface AnnotationLayerProps {
  readonly label: string;
  /** Where the screen is, in the canvas. */
  readonly frame: Box;
  /** Canvas pixels per pixel of the screen. */
  readonly scale: number;
  readonly tool: AnnotationShape['tool'];
  readonly shapes: readonly AnnotationShape[];
  readonly noteMax: number;
  readonly onDraw: (from: AnnotationPoint, to: AnnotationPoint) => void;
  readonly onNote: (at: AnnotationPoint, text: string) => void;
  /** The wheel moves the board here as it does anywhere else on it. */
  readonly onWheel?: (event: WheelEvent) => void;
}

export function AnnotationLayer({ label, frame, scale, tool, shapes, noteMax, onDraw, onNote, onWheel }: AnnotationLayerProps): ReactElement {
  const [drag, setDrag] = useState<{ from: AnnotationPoint; to: AnnotationPoint } | null>(null);
  const [writing, setWriting] = useState<AnnotationPoint | null>(null);
  const [text, setText] = useState('');
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const wheel = useRef(onWheel);
  wheel.current = onWheel;

  // Not React's `onWheel`: that one is passive, and the page would scroll.
  useEffect(() => {
    if (!surface) return undefined;
    const listener = (event: WheelEvent): void => wheel.current?.(event);
    surface.addEventListener('wheel', listener, { passive: false });
    return () => surface.removeEventListener('wheel', listener);
  }, [surface]);

  const pointOf = (event: PointerEvent): AnnotationPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  };

  function down(event: PointerEvent): void {
    if (event.button > 0) return;
    // Or the press would take the focus back from the note that this very gesture opens.
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = pointOf(event);
    setDrag({ from: point, to: point });
  }

  function up(event: PointerEvent): void {
    if (!drag) return;
    setDrag(null);
    const to = pointOf(event);
    if (tool !== 'text') return onDraw(drag.from, to);
    setText('');
    setWriting(to);
  }

  function commit(): void {
    if (writing) onNote(writing, text);
    setWriting(null);
  }

  const size = { width: frame.width / scale, height: frame.height / scale };
  const all = drag && tool !== 'text' ? [...shapes, { number: 0, tool, ...drag }] : shapes;

  return (
    <div className={styles.clip}>
      <div className={styles.frame} style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}>
        <div
          ref={setSurface}
          role="img"
          aria-label={label}
          data-board-surface=""
          className={styles.surface}
          onPointerDown={down}
          onPointerMove={(event) => {
            if (!drag) return;
            const to = pointOf(event);
            setDrag({ from: drag.from, to });
          }}
          onPointerUp={up}
          onPointerCancel={() => setDrag(null)}
        >
          <svg aria-hidden="true" width="100%" height="100%" viewBox={`0 0 ${size.width || 1} ${size.height || 1}`} preserveAspectRatio="none">
            <defs>
              <marker id="annotation-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0 0L10 5L0 10z" className={styles.head} />
              </marker>
            </defs>
            {all.map(({ number, tool: shape, from, to }) =>
              shape === 'rect' ? (
                <rect key={number} className={styles.stroke} x={Math.min(from.x, to.x)} y={Math.min(from.y, to.y)} width={Math.abs(to.x - from.x)} height={Math.abs(to.y - from.y)} />
              ) : shape === 'arrow' ? (
                <line key={number} className={styles.stroke} x1={from.x} y1={from.y} x2={to.x} y2={to.y} markerEnd="url(#annotation-head)" />
              ) : null,
            )}
          </svg>
          {shapes.map(({ number, from, to }) => (
            <span key={number} className={styles.number} style={{ left: Math.min(from.x, to.x) * scale, top: Math.min(from.y, to.y) * scale }}>
              {number}
            </span>
          ))}
        </div>
        {writing ? (
          <input
            autoFocus
            aria-label={canvasMessages().markNote}
            className={styles.note}
            style={{ left: writing.x * scale, top: writing.y * scale }}
            value={text}
            maxLength={noteMax}
            onChange={(event) => setText(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              // The board behind takes these keys to move and to let go of the screen.
              event.stopPropagation();
              if (event.key === 'Enter') commit();
              else if (event.key === 'Escape') setWriting(null);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
