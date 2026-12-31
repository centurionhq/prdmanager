/** The speaker's notes of a slide, as plain text: they come from the design, and are never projected. */
import type { ReactElement } from 'react';
import styles from './Deck.module.css';
import { deckMessages } from './deck.messages.js';

export function SlideNotes({ notes }: { readonly notes: string }): ReactElement {
  const t = deckMessages();
  return (
    <section aria-label={t.notes} className={styles.notes}>
      <h3 className={styles.label}>{t.notes}</h3>
      <p className={styles.text}>{notes === '' ? t.noNotes : notes}</p>
      <p className={styles.hint}>{t.notProjected}</p>
    </section>
  );
}
