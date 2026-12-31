/**
 * The state of a design job in the conversation (WO-943, canvas `Construir-Diseno-Trabajos.dc.html`): running,
 * queued, cancelled, failed, out of quota or turned off, always with the reason and never blocking the document.
 */
import type { ReactElement, ReactNode } from 'react';
import type { DesignJobView, DesignQuota } from '../../api/design';
import { Button } from '../Button/Button';
import styles from './JobStatus.module.css';
import { cardMessages } from '../cards.messages.js';
import { commonMessages } from '../common.messages.js';

export interface JobStatusProps {
  readonly title: string;
  readonly job: DesignJobView | null;
  /** Why the project cannot design; `null` or absent when it can. */
  readonly disabledReason?: string | null;
  readonly onCancel: (jobId: string) => void;
  readonly onRetry: (jobId: string) => void;
  readonly onDismiss: (jobId: string) => void;
  /** Shows what a finished job made; without it a finished job says nothing. */
  readonly onOpen?: (designId: string) => void;
}

/** The server writes its progress in Spanish (`designgen`): the known labels are said again from what they name. */
function progressText(label: string): string {
  const t = cardMessages().progress;
  const fixed: Readonly<Record<string, string>> = {
    'Pensando el próximo cambio': t.thinking,
    Revisando: t.reviewing,
    'Revisando el diseño': t.reviewingDesign,
    'Entregando la última versión completa': t.delivering,
    'Leyendo la skill': t.readingSkill,
  };
  if (Object.hasOwn(fixed, label)) return fixed[label]!;
  const match = /^(Leyendo|Escribiendo) (.+?)(?: \(cambio (\d+)\))?$/.exec(label);
  if (!match) return t.other(label);
  const [, verb, named = '', nth] = match;
  const path = named === 'el diseño' ? t.theDesign : named;
  if (verb === 'Leyendo') return t.reading(path);
  return nth ? t.writingAgain(path, nth) : t.writing(path);
}

function Card({ title, children, alert = false }: { readonly title: string; readonly children: ReactNode; readonly alert?: boolean }): ReactElement {
  return (
    <div className={styles.card} role={alert ? 'alert' : 'status'}>
      <strong className={styles.title}>{title}</strong>
      {children}
    </div>
  );
}

function Progress({ job }: { readonly job: DesignJobView }): ReactElement {
  const { progress } = job;
  const t = cardMessages();
  const label = progress ? t.step(progress.step, progress.total) : t.designing;
  return (
    <>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={progress?.total} aria-valuenow={progress?.step} className={styles.track}>
        <div className={progress ? styles.fill : `${styles.fill} ${styles.unknown}`} style={progress ? { width: `${(progress.step / progress.total) * 100}%` } : undefined} />
      </div>
      <p className={styles.text}>{progress ? `${label}: ${progressText(progress.label)}. ` : ''}
        {t.keepsGoing}</p>
    </>
  );
}

export function JobStatus({ title, job, disabledReason = null, onCancel, onRetry, onDismiss, onOpen }: JobStatusProps): ReactElement | null {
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
    return (
      <Card title={t.ready(title)}>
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
        {t.discard}
      </Button>
    </div>
  );

  if (job.status === 'running') {
    return (
      <Card title={t.designingTitle(title)}>
        <Progress job={job} />
        {cancel}
      </Card>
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
  if (job.status === 'cancelled') {
    return (
      <Card title={t.cancelled}>
        <p className={styles.text}>{t.cancelledBody}</p>
        {retry}
      </Card>
    );
  }
  if (job.errorCode === 'quota_exhausted') {
    return (
      <Card title={t.quotaTitle}>
        <p className={styles.text}>{t.quotaBody}</p>
      </Card>
    );
  }
  const failures: Readonly<Record<string, { readonly title: string; readonly body: string }>> = t.failures;
  const code = job.errorCode ?? '';
  const failure = Object.hasOwn(failures, code) ? failures[code]! : t.genericFailure;
  return (
    <Card title={failure.title} alert>
      <p className={styles.text}>{failure.body}</p>
      {retry}
    </Card>
  );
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
