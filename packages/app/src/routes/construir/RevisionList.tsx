/**
 * The history of a design (WO-944, SDD-141): look at a revision in the viewer, or restore it. Restoring writes a
 * new revision, so nothing is lost and no confirmation is asked.
 */
import type { ReactElement } from 'react';
import type { DesignRevision, DesignRevisionOrigin } from '@prdm/contracts';
import { Button } from '../../components/Button/Button.js';
import { formatDateTime } from '../../lib/format-date.js';
import styles from './RevisionList.module.css';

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

const ORIGINS: Record<DesignRevisionOrigin, string> = { agent: 'Agente', manual: 'A mano', restore: 'Restauración' };

export function RevisionList({ revisions, current, viewing, onView, onRestore, canRestore = true, onCompare, pending = false, error = null }: RevisionListProps): ReactElement {
  if (revisions.length === 0) return <p className={styles.note}>Todavía no hay versiones</p>;
  const shown = viewing ?? current;

  return (
    <div className={styles.history}>
      {canRestore ? <p className={styles.note}>Restaurar crea una versión nueva; no se pierde ninguna.</p> : null}
      {error !== null ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ol className={styles.list}>
        {[...revisions]
          .sort((a, b) => b.number - a.number)
          .map((revision) => (
            <li key={revision.number} aria-label={`Versión ${revision.number}`} className={styles.item}>
              <span className={styles.text}>
                <span className={styles.name}>
                  Versión {revision.number}
                  {revision.number === current ? <span className={styles.current}>Actual</span> : null}
                </span>
                <span>{revision.summary}</span>
                <span className={styles.meta}>
                  {ORIGINS[revision.origin]} · {formatDateTime(revision.createdAt)}
                </span>
              </span>
              <span className={styles.actions}>
                <Button size="sm" aria-label={`Ver versión ${revision.number}`} aria-pressed={revision.number === shown} onClick={() => onView(revision.number === current ? null : revision.number)}>
                  Ver
                </Button>
                {onCompare && revision.number !== current ? (
                  <Button size="sm" aria-label={`Comparar versión ${revision.number}`} onClick={() => onCompare(revision.number)}>
                    Comparar
                  </Button>
                ) : null}
                {canRestore && revision.number !== current ? (
                  <Button size="sm" aria-label={`Restaurar versión ${revision.number}`} disabled={pending} onClick={() => onRestore(revision.number)}>
                    Restaurar
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
      </ol>
    </div>
  );
}
