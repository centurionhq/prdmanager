/** The exports being made, or that failed, in the thread where they were asked for (WO-1073). */
import type { ReactElement } from 'react';
import type { ExportJob } from '@prdm/contracts';
import { Button } from '../../../components/Button/Button.js';
import { CopyBlock } from '../../../components/CopyBlock/CopyBlock.js';
import { shortLabel } from './formats.js';
import styles from './Export.module.css';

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

const FAILURES: Readonly<Record<string, string>> = {
  render_timeout: 'La exportación superó el tiempo máximo.',
  render_too_long: 'La animación dura más que el máximo de 30 s. Pedí en el chat que la acorte.',
  render_no_animation: 'Esta pantalla no tiene ninguna animación para grabar.',
  render_output_too_large: 'El archivo supera los 20 MB.',
  isolation_unavailable: 'Este servidor no puede dibujar el diseño de forma aislada.',
  design_too_complex: 'El diseño es demasiado complejo para exportarlo.',
  unsafe_name: 'Un archivo del diseño tiene un nombre que no se puede guardar en un ZIP.',
  export_too_large: 'El diseño ocupa demasiado para exportarlo.',
  export_too_slow: 'La exportación superó el tiempo máximo.',
  no_slides: 'La presentación no tiene diapositivas.',
  too_many_slides: 'La presentación tiene demasiadas diapositivas.',
  not_a_deck: 'Solo una presentación se exporta a PPTX.',
  export_quota: 'La organización ya ocupa todo el espacio para exportaciones.',
  access_lost: 'Ya no tenés acceso a este proyecto.',
};

function Job({ job, title, onCancel, onRetry }: TitledJob & Pick<ExportJobsProps, 'onCancel' | 'onRetry'>): ReactElement {
  const name = `${shortLabel(job.format)} · ${title}`;
  if (job.status === 'queued' || job.status === 'running') {
    return (
      <div role="status" className={styles.job}>
        <strong>{name}</strong>
        <p>{job.status === 'queued' ? 'En cola' : 'Generando'} · podés seguir escribiendo</p>
        <div>
          <Button size="sm" aria-label="Cancelar exportación" onClick={() => onCancel(job)}>
            Cancelar
          </Button>
        </div>
      </div>
    );
  }
  const cancelled = job.status === 'cancelled';
  return (
    <div role={cancelled ? 'status' : 'alert'} className={styles.job}>
      <strong>{cancelled ? `Cancelaste la exportación a ${shortLabel(job.format)}` : `No se generó el ${shortLabel(job.format)}`}</strong>
      {cancelled ? null : <p>{FAILURES[job.errorCode ?? ''] ?? 'Algo falló al generarlo.'}</p>}
      <p>El diseño y la conversación no se vieron afectados.</p>
      <div>
        <Button size="sm" onClick={() => onRetry(job)}>
          Reintentar
        </Button>
      </div>
    </div>
  );
}

/** The package for development (WO-1071): what it holds and the link the person adds to the PRD. */
function Handoff({ job, downloadUrl, handoffUrl }: { readonly job: ExportJob } & Pick<ExportJobsProps, 'downloadUrl' | 'handoffUrl'>): ReactElement {
  return (
    <div role="status" className={styles.job}>
      <strong>Paquete listo</strong>
      {job.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <p>No escribí nada en el repositorio: el enlace lo agregás vos en el PRD.</p>
      {handoffUrl ? <CopyBlock label="Enlace para el PRD" text={handoffUrl(job.designId)} /> : null}
      {downloadUrl && job.fileName ? (
        <a className={styles.link} href={downloadUrl(job)} download={job.fileName} aria-label={`Descargar ${job.fileName}`}>
          Descargar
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
            <strong>{job.fileName} está listo</strong>
            <p>Está a la derecha, en Descargas. Pide sesión y permiso, y vence.</p>
            {job.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        ),
      )}
    </>
  );
}
