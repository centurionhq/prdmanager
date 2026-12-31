/**
 * Exporting, beside the canvas (SDD-155; WO-1073, canvas `Construir-Exportar*.dc.html`): the formats of the
 * design in front, with the reason for those that cannot be had, and the files already made.
 */
import { useState, type ReactElement } from 'react';
import { exportViewportSchema, type DesignProject, type ExportJob, type ExportRequest } from '@prdm/contracts';
import type { DesignExports } from '../../../api/export.js';
import { Button } from '../../../components/Button/Button.js';
import { CopyBlock } from '../../../components/CopyBlock/CopyBlock.js';
import { formatLabel, shortLabel, viewportLabel } from './formats.js';
import styles from './Export.module.css';
import { exchangeMessages } from './exchange.messages.js';
import { formatNumber } from '../../../i18n/index.js';

/** The order the canvas draws them in. */
const ORDER = ['html', 'zip', 'markdown', 'png', 'pdf', 'pptx', 'react', 'webm', 'handoff'];

export interface ExportMenuProps {
  readonly design: DesignProject;
  readonly state: DesignExports;
  readonly onExport: (request: ExportRequest) => void;
  readonly downloadUrl: (job: ExportJob) => string;
  readonly error?: string | null;
  readonly handoffUrl?: (designId: string) => string;
}

const size = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${formatNumber(bytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`);

function expiry(expiresAt: string): string {
  const hours = Math.round((Date.parse(expiresAt) - Date.now()) / 3_600_000);
  const t = exchangeMessages();
  if (hours < 1) return t.expiresSoon;
  return hours < 48 ? t.expiresHours(hours) : t.expiresDays(Math.round(hours / 24));
}

function Formats({ state, onExport }: Pick<ExportMenuProps, 'state' | 'onExport'>): ReactElement {
  const [sizes, setSizes] = useState(false);
  const t = exchangeMessages();
  const sorted = [...state.capabilities].sort((a, b) => ORDER.indexOf(a.format) - ORDER.indexOf(b.format));
  return (
    <ul className={styles.list}>
      {sorted.map((entry) => (
        <li key={entry.format}>
          <button
            type="button"
            className={styles.format}
            aria-disabled={entry.available ? undefined : true}
            aria-expanded={entry.format === 'png' && entry.available ? sizes : undefined}
            onClick={() => {
              if (!entry.available) return;
              if (entry.format === 'png') setSizes((open) => !open);
              else onExport({ format: entry.format });
            }}
          >
            <span>{formatLabel(entry.format)}</span>
            <span className={styles.meta}>{entry.available ? '→' : t.unavailable}</span>
          </button>
          {entry.available ? null : <p className={styles.reason}>{t.unavailableReason(entry.reason ?? '', entry.message ?? '')}</p>}
          {entry.format === 'png' && sizes ? (
            <div className={styles.sizes}>
              {exportViewportSchema.options.map((viewport) => (
                <Button key={viewport} size="sm" onClick={() => onExport({ format: 'png', viewport })}>
                  {viewportLabel(viewport)}
                </Button>
              ))}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Downloads({ state, onExport, downloadUrl }: Pick<ExportMenuProps, 'state' | 'onExport' | 'downloadUrl'>): ReactElement | null {
  const made = state.exports.filter((job) => job.status === 'succeeded' || job.status === 'expired').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (made.length === 0) return null;
  const t = exchangeMessages();
  return (
    <>
      <h3 className={styles.heading}>{t.downloads}</h3>
      <ul className={styles.list}>
        {made.map((job) => (
          <li key={job.id} className={styles.download}>
            <span className={styles.file}>{job.fileName ?? shortLabel(job.format)}</span>
            {job.status === 'succeeded' && job.fileName ? (
              <>
                <span className={styles.meta}>
                  {size(job.bytes ?? 0)}
                  {job.expiresAt ? ` · ${expiry(job.expiresAt)}` : ''}
                </span>
                <a className={styles.link} href={downloadUrl(job)} download={job.fileName} aria-label={t.downloadFile(job.fileName)}>
                  {t.download}
                </a>
              </>
            ) : (
              <>
                <span className={styles.meta}>{t.expired}</span>
                <Button size="sm" aria-label={t.repeatFormat(shortLabel(job.format))} onClick={() => onExport({ format: job.format })}>
                  {t.repeat}
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

export function ExportMenu({ design, state, onExport, downloadUrl, error = null, handoffUrl }: ExportMenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const t = exchangeMessages();
  return (
    <section aria-label={t.export} className={styles.menu}>
      <div className={styles.head}>
        <span className={styles.title}>
          {design.title} · v{design.revision}
        </span>
        <Button size="sm" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {t.export}
        </Button>
      </div>
      {error ? (
        <p role="alert" className={styles.reason}>
          {error}
        </p>
      ) : null}
      {open ? <Formats state={state} onExport={onExport} /> : null}
      <Downloads state={state} onExport={onExport} downloadUrl={downloadUrl} />
      {handoffUrl && state.exports.some((job) => job.format === 'handoff' && (job.status === 'succeeded' || job.status === 'expired')) ? (
        <>
          <h3 className={styles.heading}>{t.prdLink}</h3>
          <CopyBlock label={t.prdLink} text={handoffUrl(design.id)} />
        </>
      ) : null}
    </section>
  );
}
