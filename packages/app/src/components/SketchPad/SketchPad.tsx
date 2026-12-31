/**
 * Freehand sketch (SDD-156; canvas `Construir-Vivo-Boceto`). What comes out is an SVG made of numbers only.
 * There is no drawing with the keyboard: the description written with the message is the alternative.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './SketchPad.module.css';
import { canvasMessages } from '../canvas.messages.js';

export type Stroke = readonly (readonly [number, number])[];

/** By its name the message field knows the attached file is a drawing. */
export const SKETCH_FILE_NAME = 'boceto.svg';

const WIDTH = 800;
const HEIGHT = 500;
const MAX_STROKES = 300;
const MAX_POINTS = 2000;
const LINE = 'fill="none" stroke="#1a1a1a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"';

const points = (stroke: Stroke) => stroke.map(([x, y]) => `${x},${y}`).join(' ');

export function sketchSvg(strokes: readonly Stroke[]): string {
  const lines = strokes.map((stroke) => `<polyline points="${points(stroke)}" ${LINE}/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}">${lines}</svg>`;
}

export function SketchPad({ onAttach, onClose }: { readonly onAttach: (svg: string) => void; readonly onClose: () => void }): ReactElement {
  const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
  const drawing = useRef(false);
  const pad = useRef<HTMLElement>(null);
  // It opens as the thing in hand: Esc closes it from there.
  useEffect(() => pad.current?.focus(), []);

  function at(event: PointerEvent<SVGSVGElement>): readonly [number, number] {
    const box = event.currentTarget.getBoundingClientRect();
    const scale = box.width ? WIDTH / box.width : 1;
    const within = (value: number, max: number) => Math.round(Math.min(max, Math.max(0, value * scale)));
    return [within(event.clientX - box.left, WIDTH), within(event.clientY - box.top, HEIGHT)];
  }

  function down(event: PointerEvent<SVGSVGElement>): void {
    if (event.button !== 0 || strokes.length >= MAX_STROKES) return;
    // Keeps the stroke when the pointer leaves the surface.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drawing.current = true;
    const point = at(event);
    setStrokes((all) => [...all, [point]]);
  }

  function move(event: PointerEvent<SVGSVGElement>): void {
    if (!drawing.current) return;
    const point = at(event);
    setStrokes((all) => {
      const last = all.at(-1);
      return !last || last.length >= MAX_POINTS ? all : [...all.slice(0, -1), [...last, point]];
    });
  }

  const up = () => {
    drawing.current = false;
  };

  function keyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onClose();
  }

  return (
    <section ref={pad} tabIndex={-1} aria-label={canvasMessages().sketchPad} className={styles.pad} onKeyDown={keyDown}>
      <p className={styles.name}>{canvasMessages().sketchPadActive}</p>
      <svg role="img" aria-label={canvasMessages().sketch} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className={styles.surface} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {strokes.map((stroke, index) => (
          <polyline key={index} points={points(stroke)} />
        ))}
      </svg>
      <div className={styles.actions}>
        <Button size="sm" disabled={strokes.length === 0} onClick={() => setStrokes((all) => all.slice(0, -1))}>
          {canvasMessages().undo}
        </Button>
        <Button size="sm" disabled={strokes.length === 0} onClick={() => setStrokes([])}>
          {canvasMessages().clearAll}
        </Button>
        <Button size="sm" variant="primary" disabled={strokes.length === 0} onClick={() => onAttach(sketchSvg(strokes))}>
          {canvasMessages().attachToMessage}
        </Button>
      </div>
    </section>
  );
}
