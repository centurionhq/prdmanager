/**
 * The state of a design job in the conversation (WO-943, canvas `Construir-Diseno-Trabajos.dc.html`): running,
 * queued, cancelled, failed, out of quota or turned off, always with the reason and never blocking the document.
 */
import type { ReactElement, ReactNode } from 'react';
import type { DesignJobView, DesignQuota } from '../../api/design';
import { Button } from '../Button/Button';
import styles from './JobStatus.module.css';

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

/** Codes are for logs; the person gets a sentence, and an unknown code a generic one. */
const FAILURES: Readonly<Record<string, { readonly title: string; readonly body: string }>> = {
  validation_failed: {
    title: 'El diseño no pasó la comprobación',
    body: 'Quedó algo que no se puede mostrar, como un recurso externo, y el agente no pudo quitarlo. El documento no cambió.',
  },
  element_locked: {
    title: 'Lo pedido está bloqueado',
    body: 'El cambio tocaba un elemento que alguien bloqueó, así que no se hizo. Desbloquealo para cambiarlo.',
  },
};
const GENERIC_FAILURE = { title: 'No se pudo terminar el diseño', body: 'Lo que alcanzó a escribir quedó guardado. El documento no cambió.' };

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
  const label = progress ? `Paso ${progress.step} de ${progress.total}` : 'Diseñando';
  return (
    <>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={progress?.total} aria-valuenow={progress?.step} className={styles.track}>
        <div className={progress ? styles.fill : `${styles.fill} ${styles.unknown}`} style={progress ? { width: `${(progress.step / progress.total) * 100}%` } : undefined} />
      </div>
      <p className={styles.text}>{progress ? `${label}: ${progress.label}. ` : ''}Sigue aunque cierres la pestaña.</p>
    </>
  );
}

export function JobStatus({ title, job, disabledReason = null, onCancel, onRetry, onDismiss, onOpen }: JobStatusProps): ReactElement | null {
  if (disabledReason !== null) {
    return (
      <Card title="El diseño está apagado en este proyecto">
        <p className={styles.text}>{disabledReason}</p>
      </Card>
    );
  }
  if (!job) return null;
  if (job.status === 'succeeded') {
    if (!onOpen) return null;
    return (
      <Card title={`«${title}» está listo`}>
        <div className={styles.actions}>
          <Button variant="primary" onClick={() => onOpen(job.designId)}>
            Abrir diseño
          </Button>
        </div>
      </Card>
    );
  }

  const cancel = (
    <div className={styles.actions}>
      <Button onClick={() => onCancel(job.id)}>Cancelar diseño</Button>
    </div>
  );
  const retry = (
    <div className={styles.actions}>
      <Button variant="primary" onClick={() => onRetry(job.id)}>
        Reintentar
      </Button>
      <Button variant="ghost" onClick={() => onDismiss(job.id)}>
        Descartar
      </Button>
    </div>
  );

  if (job.status === 'running') {
    return (
      <Card title={`Diseñando «${title}»`}>
        <Progress job={job} />
        {cancel}
      </Card>
    );
  }
  if (job.status === 'queued') {
    return (
      <Card title={job.queuePosition === null ? 'En cola' : `En cola, puesto ${job.queuePosition}`}>
        <p className={styles.text}>Se genera un diseño a la vez. «{title}» arranca solo cuando le toque.</p>
        {cancel}
      </Card>
    );
  }
  if (job.status === 'cancelled') {
    return (
      <Card title="Cancelaste el diseño">
        <p className={styles.text}>Lo que alcanzó a escribir quedó guardado.</p>
        {retry}
      </Card>
    );
  }
  if (job.errorCode === 'quota_exhausted') {
    return (
      <Card title="Se agotó el cupo de diseño de hoy">
        <p className={styles.text}>Vuelve mañana. Lo generado queda guardado y el documento se sigue construyendo.</p>
      </Card>
    );
  }
  const failure = FAILURES[job.errorCode ?? ''] ?? GENERIC_FAILURE;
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
        <span>{percent} % usado</span>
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
      <Meter label="Cupo de chat" used={quota.chat.used} limit={quota.chat.limit} />
      <Meter label="Cupo de diseño" used={quota.design.used} limit={quota.design.limit} />
    </div>
  );
}
