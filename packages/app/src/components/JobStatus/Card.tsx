/** The plate of a design job and the pieces its states share (WO-1425). */
import type { ReactElement, ReactNode } from 'react';
import styles from './JobStatus.module.css';
import { cardMessages } from '../cards.messages.js';
import { formatNumber } from '../../i18n/format.js';
import type { DesignJobView } from '../../api/design';

export interface CardProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly alert?: boolean;
  /** How long the job has run, opposite the title. */
  readonly time?: string | null;
}

export function Card({ title, children, alert = false, time = null }: CardProps): ReactElement {
  return (
    <div className={alert ? `${styles.card} ${styles.alert}` : styles.card} role={alert ? 'alert' : 'status'}>
      <div className={styles.head}>
        <strong className={styles.title}>{title}</strong>
        {/* Off, so that the running clock is not read out every second. */}
        {time ? <span className={styles.number} aria-live="off">{time}</span> : null}
      </div>
      {children}
    </div>
  );
}

export function Warning({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <p className={styles.warning}>
      <span className={styles.mark} aria-hidden="true" />
      {children}
    </p>
  );
}

/** File names in the mono face, separated by commas. */
export function Files({ paths }: { readonly paths: readonly string[] }): ReactElement {
  return (
    <>
      {paths.map((path, at) => (
        <span key={path}>
          {at > 0 ? ', ' : ''}
          <span className={styles.mono}>{path}</span>
        </span>
      ))}
    </>
  );
}

/** From the start of the job to `until`; `null` when it never started. */
export function elapsed(startedAt: string | null, until: number): string | null {
  if (startedAt === null) return null;
  const seconds = Math.max(0, Math.floor((until - Date.parse(startedAt)) / 1000));
  if (Number.isNaN(seconds)) return null;
  return cardMessages().job.elapsed(Math.floor(seconds / 60), String(seconds % 60).padStart(2, '0'));
}

export function duration(job: DesignJobView): string | null {
  return job.finishedAt === null ? null : elapsed(job.startedAt, Date.parse(job.finishedAt));
}

export function consumption({ used, budget }: NonNullable<DesignJobView['usage']>): string {
  const t = cardMessages().job;
  return budget > 0 ? t.usedOf(formatNumber(used), formatNumber(budget)) : t.used(formatNumber(used));
}
