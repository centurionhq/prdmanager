/** «Anterior · 3 / 5 · Siguiente» (canvas `Construir-Deck-Presentar`). */
import type { ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './SlideNavigator.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface SlideNavigatorProps {
  readonly number: number;
  readonly total: number;
  readonly onStep: (step: 'next' | 'previous') => void;
}

export function SlideNavigator({ number, total, onStep }: SlideNavigatorProps): ReactElement {
  return (
    <div role="group" aria-label={canvasMessages().slides} className={styles.navigator}>
      <Button size="sm" disabled={number <= 1} onClick={() => onStep('previous')}>
        {canvasMessages().previous}
      </Button>
      <output aria-live="polite" className={styles.position}>
        {number} / {total}
      </output>
      <Button size="sm" disabled={number >= total} onClick={() => onStep('next')}>
        {canvasMessages().next}
      </Button>
    </div>
  );
}
