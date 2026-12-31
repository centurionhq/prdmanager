/** One of the detail's three questions, with its step number and, when it has nothing yet, why. */
import { useId, type ReactElement, type ReactNode } from 'react';
import { Skeleton } from '../Skeleton/Skeleton.js';
import styles from './FeatureDetail.module.css';

export function Block({ step, title, children }: { readonly step: string; readonly title: string; readonly children: ReactNode }): ReactElement {
  const id = useId();
  return (
    <section className={styles.block} aria-labelledby={id}>
      <h3 id={id} className={styles.question}>
        <span aria-hidden="true" className={styles.step}>
          {step}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

export function Loading({ text, rows }: { readonly text: string; readonly rows: number }): ReactElement {
  return (
    <>
      <p role="status" className={styles.muted}>
        {text}
      </p>
      <div aria-hidden="true">
        <Skeleton rows={rows} />
      </div>
    </>
  );
}

export function Absence({ title, body }: { readonly title: string; readonly body?: string }): ReactElement {
  return (
    <div className={styles.absence}>
      <p className={styles.absenceTitle}>{title}</p>
      {body ? <p className={styles.muted}>{body}</p> : null}
    </div>
  );
}
