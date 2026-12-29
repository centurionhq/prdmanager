/** The speaker's notes of a slide, as plain text: they come from the design, and are never projected. */
import type { ReactElement } from 'react';
import styles from './Deck.module.css';

export function SlideNotes({ notes }: { readonly notes: string }): ReactElement {
  return (
    <section aria-label="Notas del orador" className={styles.notes}>
      <h3 className={styles.label}>Notas del orador</h3>
      <p className={styles.text}>{notes === '' ? 'Sin notas en esta diapositiva.' : notes}</p>
      <p className={styles.hint}>No se proyectan.</p>
    </section>
  );
}
