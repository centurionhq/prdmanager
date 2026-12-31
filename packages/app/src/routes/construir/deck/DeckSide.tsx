/** Beside the board, about the chosen slide (canvas `Construir-Deck`): its notes, and what is done with it. */
import type { ReactElement, ReactNode } from 'react';
import type { Slide } from './deck-source.js';
import styles from './Deck.module.css';
import { SlideNotes } from './SlideNotes.js';
import { deckMessages } from './deck.messages.js';

export interface DeckSideProps {
  readonly slide: Slide | null;
  /** The buttons over the notes. */
  readonly children?: ReactNode;
  /** Why the last change of the slides could not be made. */
  readonly error?: string | null;
}

export function DeckSide({ slide, children = null, error = null }: DeckSideProps): ReactElement {
  return (
    <div role="group" aria-label={deckMessages().canvasPanel} className={styles.side}>
      {children ? <div className={styles.actions}>{children}</div> : null}
      {error !== null ? (
        <p role="alert" className={styles.hint}>
          {error}
        </p>
      ) : null}
      {slide ? <SlideNotes notes={slide.notes} /> : null}
    </div>
  );
}
