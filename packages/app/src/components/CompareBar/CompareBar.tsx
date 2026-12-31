/**
 * «Antes / Ahora» over the canvas (SDD-161, canvas `Construir-Lienzo-Edicion*`, states 04 and 07): the element
 * as it looked before a change and as it looks now, with the way to take the change back. The looks are what
 * the frame said: only colors and type are used, as values of those properties.
 */
import type { CSSProperties, ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './CompareBar.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface Look {
  readonly text: string;
  readonly styles: Readonly<Partial<Record<string, string>>>;
}

export interface CompareBarProps {
  readonly before: Look;
  readonly after: Look;
  /** The design the undo reaches. */
  readonly title: string;
  readonly disabled?: boolean;
  readonly onUndo: () => void;
}

const SIZE_MIN = 10;
const SIZE_MAX = 18;
const TEXT_MAX = 40;

function chip({ styles: of }: Look): CSSProperties {
  const size = Number.parseFloat(of['font-size'] ?? '');
  return {
    color: of.color,
    backgroundColor: of['background-color'],
    fontWeight: of['font-weight'],
    // A sample: a headline does not get to cover the canvas.
    fontSize: Number.isFinite(size) ? Math.min(SIZE_MAX, Math.max(SIZE_MIN, size / 1.6)) : undefined,
  };
}

export function CompareBar({ before, after, title, disabled, onUndo }: CompareBarProps): ReactElement {
  const t = canvasMessages();
  return (
    <div role="group" aria-label={t.beforeAndNow} className={styles.bar}>
      {t.earlier}{' '}
      <span className={styles.chip} style={chip(before)}>
        {before.text.slice(0, TEXT_MAX)}
      </span>{' '}
      {t.now}{' '}
      <span className={styles.chip} style={chip(after)}>
        {after.text.slice(0, TEXT_MAX)}
      </span>
      <Button size="sm" disabled={disabled} onClick={onUndo}>
        <span aria-hidden="true">↶ </span>
        {t.undoIn(title)}
      </Button>
    </div>
  );
}
