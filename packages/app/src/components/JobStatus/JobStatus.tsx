/**
 * The state of a design job in the conversation (WO-943, canvas `Construir-Diseno-Trabajos.dc.html`): running,
 * queued, cancelled, failed, out of quota or turned off, always with the reason and never blocking the document.
 */
import type { ReactElement } from 'react';
import type { DesignJobView, DesignQuota } from '../../api/design';
import { Button } from '../Button/Button';
import styles from './JobStatus.module.css';
import { cardMessages } from '../cards.messages.js';
import { commonMessages } from '../common.messages.js';
import { CancelledJob } from './CancelledJob';
import { Card, Warning } from './Card';
import { FailedJob } from './FailedJob';
import { RunningJob } from './RunningJob';

export interface JobStatusProps {
  readonly title: string;
  readonly job: DesignJobView | null;
  /** Why the project cannot design; `null` or absent when it can. */
  readonly disabledReason?: string | null;
  readonly onCancel: (jobId: string) => void;
  readonly onRetry: (jobId: string) => void;
  readonly onDismiss: (jobId: string) => void;
  /** Keeps or discards what a cancelled job wrote. */
  readonly onSettle: (jobId: string, action: 'keep' | 'discard') => void;
  /** Shows what a finished job made; without it a finished job says nothing. */
  readonly onOpen?: (designId: string) => void;
}

export function JobStatus({ title, job, disabledReason = null, onCancel, onRetry, onDismiss, onSettle, onOpen }: JobStatusProps): ReactElement | null {
  const t = cardMessages();
  if (disabledReason !== null) {
    return (
      <Card title={t.designOff}>
        <p className={styles.text}>{disabledReason}</p>
      </Card>
    );
  }
  if (!job) return null;
  if (job.status === 'succeeded') {
    if (!onOpen) return null;
    const said: Readonly<Record<string, string>> = t.notes;
    const notes = (job.notes ?? []).filter((note) => Object.hasOwn(said, note));
    return (
      <Card title={notes.length > 0 ? t.readyWithNotes(title) : t.ready(title)}>
        {notes.length > 0 ? (
          <>
            {notes.map((note) => (
              <Warning key={note}>{said[note]}</Warning>
            ))}
            <p className={styles.text}>{t.notesTodo}</p>
          </>
        ) : null}
        <div className={styles.actions}>
          <Button variant="primary" onClick={() => onOpen(job.designId)}>
            {t.openDesign}
          </Button>
        </div>
      </Card>
    );
  }

  const cancel = (
    <div className={styles.actions}>
      <Button onClick={() => onCancel(job.id)}>{t.cancelDesign}</Button>
    </div>
  );
  const retry = (
    <div className={styles.actions}>
      <Button variant="primary" onClick={() => onRetry(job.id)}>
        {commonMessages().retry}
      </Button>
      <Button variant="ghost" onClick={() => onDismiss(job.id)}>
        {commonMessages().close}
      </Button>
    </div>
  );

  if (job.status === 'running') {
    return (
      <RunningJob title={title} job={job}>
        {cancel}
      </RunningJob>
    );
  }
  if (job.status === 'queued') {
    return (
      <Card title={job.queuePosition === null ? t.queued : t.queuedAt(job.queuePosition)}>
        <p className={styles.text}>{t.oneAtATime(title)}</p>
        {cancel}
      </Card>
    );
  }
  if (job.status === 'cancelled') return <CancelledJob job={job} retry={retry} onSettle={onSettle} onOpen={onOpen} />;
  if (job.errorCode === 'quota_exhausted') {
    return (
      <Card title={t.quotaTitle}>
        <p className={styles.text}>{t.quotaBody}</p>
      </Card>
    );
  }
  return <FailedJob job={job}>{retry}</FailedJob>;
}

function Meter({ label, used, limit }: { readonly label: string; readonly used: number; readonly limit: number }): ReactElement {
  const percent = limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));
  return (
    <div className={styles.quota}>
      <span className={styles.quotaText}>
        <span>{label}</span>
        <span>{cardMessages().percentUsed(percent)}</span>
      </span>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className={styles.track}>
        <div className={styles.fill} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** Chat and design are metered apart (SDD-141). */
export function QuotaMeters({ quota }: { readonly quota: DesignQuota }): ReactElement {
  return (
    <div className={styles.quotas}>
      <Meter label={cardMessages().chatQuota} used={quota.chat.used} limit={quota.chat.limit} />
      <Meter label={cardMessages().designQuota} used={quota.design.used} limit={quota.design.limit} />
    </div>
  );
}
