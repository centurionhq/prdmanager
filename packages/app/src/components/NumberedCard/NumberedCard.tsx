import { useId, type ReactElement, type ReactNode } from 'react';
import styles from './NumberedCard.module.css';

export interface NumberedCardProps {
  /** «01», «02»… Absent on the profile's cards. */
  readonly number?: string;
  readonly title: string;
  /** Short state drawn beside the title, like «Solo lectura». */
  readonly badge?: ReactNode;
  readonly description?: ReactNode;
  /** The body runs edge to edge under a ruled head: for tables. */
  readonly flush?: boolean;
  /**
   * How the head is drawn; `ruled` (the default) has the divider under it. The others have none: `plain` has a
   * small title (profile), `lead` a roomier card (the profile's language), `inline` puts the sentence beside the
   * title and `stacked` puts the number over it (audit log).
   */
  readonly head?: 'ruled' | 'plain' | 'lead' | 'inline' | 'stacked';
  /** For a caller that names something else after the card's title. */
  readonly titleId?: string;
  readonly children: ReactNode;
}

/** The card every Ajustes screen is made of (SDD-190): number, title, one sentence and the content. */
export function NumberedCard({ number, title, badge, description, flush = false, head = 'ruled', titleId, children }: NumberedCardProps): ReactElement {
  const generated = useId();
  const id = titleId ?? generated;
  const className = [styles.card, flush ? styles.flush : null, head === 'ruled' ? null : styles[head]].filter(Boolean).join(' ');
  return (
    <section className={className} aria-labelledby={id}>
      <div className={styles.head}>
        <div className={styles.titleRow}>
          {number ? (
            <span className={styles.number} aria-hidden="true">
              {number}
            </span>
          ) : null}
          <h2 id={id} className={styles.title}>
            {title}
          </h2>
          {badge}
        </div>
        {description ? <p className={styles.description}>{description}</p> : null}
      </div>
      <div className={styles.body}>{children}</div>
    </section>
  );
}
