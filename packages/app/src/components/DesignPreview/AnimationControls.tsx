/**
 * Play, pause and start over the animations of the screen in use (SDD-156, WO-1096; canvas
 * `Construir-Vivo-Animacion`). Space on this bar plays or pauses; what moves is inside the isolated frame.
 */
import type { KeyboardEvent, ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './AnimationControls.module.css';
import { canvasMessages } from '../canvas.messages.js';

export type AnimationAction = 'play' | 'pause' | 'restart';
export interface AnimationState {
  readonly playing: boolean;
  /** Seconds. */
  readonly time: number;
  readonly duration: number;
  /** The person's system asks for less movement. */
  readonly reduced: boolean;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function AnimationControls({ playing, time, duration, reduced, onAction }: AnimationState & { readonly onAction: (action: AnimationAction) => void }): ReactElement {
  const t = canvasMessages();
  const toggle = () => onAction(playing ? 'pause' : 'play');
  function keyDown(event: KeyboardEvent): void {
    if (event.key !== ' ') return;
    // Also when a button has the focus: Space is one thing on this bar.
    event.preventDefault();
    toggle();
  }
  return (
    <div role="group" aria-label={t.animation} className={styles.bar} onKeyDown={keyDown} onKeyUp={(event) => event.key === ' ' && event.preventDefault()}>
      <Button size="sm" onClick={toggle}>
        {playing ? t.pause : t.play}
      </Button>
      <Button size="sm" onClick={() => onAction('restart')}>
        {t.restart}
      </Button>
      <span className={styles.time}>
        {clock(time)} / {clock(duration)}
      </span>
      <span className={styles.hint}>{t.spaceHint}</span>
      {reduced ? <p className={styles.note}>{t.reducedMotion}</p> : null}
    </div>
  );
}
