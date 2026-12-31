/**
 * The history of a design (WO-944, SDD-141): look at a revision in the viewer, or restore it. Restoring writes a
 * new revision, so nothing is lost and no confirmation is asked.
 */
import type { ReactElement } from 'react';
import type { DesignRevision, DesignRevisionOrigin } from '@prdm/contracts';
import { Button } from '../../components/Button/Button.js';
import { formatDateTime } from '../../lib/format-date.js';
import styles from './RevisionList.module.css';
import { designMessages } from './design.messages.js';

export interface RevisionListProps {
  readonly revisions: readonly DesignRevision[];
  readonly current: number;
  /** `null` while looking at the current one. */
  readonly viewing: number | null;
  readonly onView: (number: number | null) => void;
  readonly onRestore: (number: number) => void;
  readonly canRestore?: boolean;
  /** Puts a version beside the current one. */
  readonly onCompare?: (number: number) => void;
  readonly pending?: boolean;
  readonly error?: string | null;
}

const originLabel = (origin: DesignRevisionOrigin): string => designMessages().origins[origin];

export function RevisionList({ revisions, current, viewing, onView, onRestore, canRestore = true, onCompare, pending = false, error = null }: RevisionListProps): ReactElement {
  const t = designMessages();
  if (revisions.length === 0) return <p className={styles.note}>{t.noVersions}</p>;
  const shown = viewing ?? current;

  return (
    <div className={styles.history}>
      {canRestore ? <p className={styles.note}>{t.restoreNote}</p> : null}
      {error !== null ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ol className={styles.list}>
        {[...revisions]
          .sort((a, b) => b.number - a.number)
          .map((revision) => (
            <li key={revision.number} aria-label={t.version(revision.number)} className={styles.item}>
              <span className={styles.text}>
                <span className={styles.name}>
                  {t.version(revision.number)}
                  {revision.number === current ? <span className={styles.current}>{t.current}</span> : null}
                </span>
                <span>{revision.summary}</span>
                <span className={styles.meta}>
                  {originLabel(revision.origin)} · {formatDateTime(revision.createdAt)}
                </span>
              </span>
              <span className={styles.actions}>
                <Button size="sm" aria-label={t.viewVersion(revision.number)} aria-pressed={revision.number === shown} onClick={() => onView(revision.number === current ? null : revision.number)}>
                  {t.view}
                </Button>
                {onCompare && revision.number !== current ? (
                  <Button size="sm" aria-label={t.compareVersion(revision.number)} onClick={() => onCompare(revision.number)}>
                    {t.compare}
                  </Button>
                ) : null}
                {canRestore && revision.number !== current ? (
                  <Button size="sm" aria-label={t.restoreVersion(revision.number)} disabled={pending} onClick={() => onRestore(revision.number)}>
                    {t.restore}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
      </ol>
    </div>
  );
}
