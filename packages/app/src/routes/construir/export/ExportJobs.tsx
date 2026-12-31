/** The exports being made, or that failed, in the thread where they were asked for (WO-1073). */
import type { ReactElement } from 'react';
import type { ExportJob } from '@prdm/contracts';
import { Button } from '../../../components/Button/Button.js';
import { CopyBlock } from '../../../components/CopyBlock/CopyBlock.js';
import { shortLabel } from './formats.js';
import styles from './Export.module.css';
import { exchangeMessages } from './exchange.messages.js';

export interface TitledJob {
  readonly job: ExportJob;
  readonly title: string;
}

export interface ExportJobsProps {
  readonly jobs: readonly TitledJob[];
  /** Those that finished while the person was looking. */
  readonly finished: readonly TitledJob[];
  readonly onCancel: (job: ExportJob) => void;
  readonly onRetry: (job: ExportJob) => void;
  readonly downloadUrl?: (job: ExportJob) => string;
  readonly handoffUrl?: (designId: string) => string;
}

function Job({ job, title, onCancel, onRetry }: TitledJob & Pick<ExportJobsProps, 'onCancel' | 'onRetry'>): ReactElement {
  const name = `${shortLabel(job.format)} · ${title}`;
  const t = exchangeMessages();
  if (job.status === 'queued' || job.status === 'running') {
    return (
      <div role="status" className={styles.job}>
        <strong>{name}</strong>
        <p>{t.keepWriting(job.status === 'queued' ? t.queued : t.generating)}</p>
        <div>
          <Button size="sm" aria-label={t.cancelExport} onClick={() => onCancel(job)}>
            {t.cancel}
          </Button>
        </div>
      </div>
    );
  }
  const cancelled = job.status === 'cancelled';
  return (
    <div role={cancelled ? 'status' : 'alert'} className={styles.job}>
      <strong>{cancelled ? t.cancelled(shortLabel(job.format)) : t.notGenerated(shortLabel(job.format))}</strong>
      {cancelled ? null : <p>{t.failures[job.errorCode ?? ''] ?? t.failed}</p>}
      <p>{t.unaffected}</p>
      <div>
        <Button size="sm" onClick={() => onRetry(job)}>
          {t.retry}
        </Button>
      </div>
    </div>
  );
}

/** The package for development (WO-1071): what it holds and the link the person adds to the PRD. */
function Handoff({ job, downloadUrl, handoffUrl }: { readonly job: ExportJob } & Pick<ExportJobsProps, 'downloadUrl' | 'handoffUrl'>): ReactElement {
  const t = exchangeMessages();
  return (
    <div role="status" className={styles.job}>
      <strong>{t.packageReady}</strong>
      {job.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <p>{t.nothingWritten}</p>
      {handoffUrl ? <CopyBlock label={t.prdLink} text={handoffUrl(job.designId)} /> : null}
      {downloadUrl && job.fileName ? (
        <a className={styles.link} href={downloadUrl(job)} download={job.fileName} aria-label={t.downloadFile(job.fileName)}>
          {t.download}
        </a>
      ) : null}
    </div>
  );
}

export function ExportJobs({ jobs, finished, onCancel, onRetry, downloadUrl, handoffUrl }: ExportJobsProps): ReactElement {
  return (
    <>
      {jobs.map(({ job, title }) => (
        <Job key={job.id} job={job} title={title} onCancel={onCancel} onRetry={onRetry} />
      ))}
      {finished.map(({ job }) =>
        job.format === 'handoff' ? (
          <Handoff key={job.id} job={job} downloadUrl={downloadUrl} handoffUrl={handoffUrl} />
        ) : (
          <div key={job.id} role="status" className={styles.job}>
            <strong>{exchangeMessages().isReady(job.fileName ?? '')}</strong>
            <p>{exchangeMessages().inDownloads}</p>
            {job.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        ),
      )}
    </>
  );
}
