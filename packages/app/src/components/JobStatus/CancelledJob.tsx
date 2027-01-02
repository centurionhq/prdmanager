/** A cancelled design: whether anything was written, and keeping or discarding it (WO-1427). */
import type { ReactElement, ReactNode } from 'react';
import type { DesignJobView } from '../../api/design';
import { Button } from '../Button/Button';
import { cardMessages } from '../cards.messages.js';
import { Card, Files, Warning, consumption, duration } from './Card';
import styles from './JobStatus.module.css';

interface CancelledJobProps {
  readonly job: DesignJobView;
  /** Retry and close, for a job that left nothing to decide. */
  readonly retry: ReactNode;
  readonly onSettle: (jobId: string, action: 'keep' | 'discard') => void;
  readonly onOpen: ((designId: string) => void) | undefined;
}

function Saved({ job }: { readonly job: DesignJobView }): ReactElement {
  const t = cardMessages();
  const { saved } = job;
  if (!saved || saved.length === 0) return <p className={styles.text}>{t.job.savedUnknown}</p>;
  return (
    <p className={styles.text}>
      {job.designIsNew === false ? t.job.savedChanges : `${t.job.savedScreens(saved.length)}${t.job.colon}`}
      <Files paths={saved} />.
    </p>
  );
}

function Spent({ job }: { readonly job: DesignJobView }): ReactElement | null {
  const parts = [job.usage ? consumption(job.usage) : null, duration(job)].filter((part) => part !== null);
  return parts.length === 0 ? null : <p className={styles.number}>{parts.join(' · ')}</p>;
}

function Undecided({ job, onSettle }: Pick<CancelledJobProps, 'job' | 'onSettle'>): ReactElement {
  const t = cardMessages();
  const canDiscard = job.written === 'undecided';
  return (
    <Card title={job.designIsNew === false ? t.job.cancelledChange : t.cancelled}>
      <Saved job={job} />
      <Spent job={job} />
      {!canDiscard ? <Warning>{t.job.cannotDiscard}</Warning> : null}
      {canDiscard && job.designIsNew !== undefined ? <p className={styles.text}>{job.designIsNew ? t.job.emptiesDesign : t.job.revertsDesign}</p> : null}
      <div className={styles.actions}>
        <Button variant="primary" onClick={() => onSettle(job.id, 'keep')}>
          {t.job.keep}
        </Button>
        {canDiscard ? (
          <Button variant="destructive" onClick={() => onSettle(job.id, 'discard')}>
            {t.discard}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

export function CancelledJob({ job, retry, onSettle, onOpen }: CancelledJobProps): ReactElement {
  const t = cardMessages();
  const { written, saved } = job;
  if (written === 'undecided' || written === 'keep_only') return <Undecided job={job} onSettle={onSettle} />;
  if (written === 'kept') {
    return (
      <Card title={t.job.kept}>
        {saved && saved.length > 0 ? (
          <p className={styles.text}>
            {t.screens(saved.length)}
            {t.job.colon}
            <Files paths={saved} />.
          </p>
        ) : null}
        {onOpen ? (
          <div className={styles.actions}>
            <Button onClick={() => onOpen(job.designId)}>{t.openDesign}</Button>
          </div>
        ) : null}
      </Card>
    );
  }
  if (written === 'discarded') {
    return (
      <Card title={t.job.discarded}>
        <p className={styles.text}>{job.designIsNew ? t.job.emptied : t.job.reverted}</p>
      </Card>
    );
  }
  // An older server does not say what was written, but a job that never started wrote nothing.
  if (job.startedAt === null) {
    return (
      <Card title={t.job.neverStarted}>
        <p className={styles.text}>{job.usage && job.usage.used > 0 ? t.job.nothingWritten : t.job.nothingSpent}</p>
        {retry}
      </Card>
    );
  }
  return (
    <Card title={t.cancelled}>
      <p className={styles.text}>{written === 'none' ? t.job.nothingWritten : t.cancelledBody}</p>
      {written === 'none' ? <Spent job={job} /> : null}
      {retry}
    </Card>
  );
}
