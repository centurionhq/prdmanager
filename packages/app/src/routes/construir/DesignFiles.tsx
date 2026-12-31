/** The files of every design of the conversation (WO-942, canvas `Construir-Diseno-Archivos.dc.html`). */
import type { ReactElement } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { getDesign, type DesignDetail } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { Skeleton } from '../../components/index.js';
import styles from './CanvasTabs.module.css';
import { useLoad } from './use-load.js';
import { designMessages } from './design.messages.js';

export interface DesignFilesProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designs: readonly DesignProject[];
  readonly onOpen: (designId: string, path: string) => void;
}

const kilobytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KB`;

export function DesignFiles({ orgSlug, projectSlug, designs, onOpen }: DesignFilesProps): ReactElement {
  const key = designs.map((design) => `${design.id}:${design.revision}`).join();
  const { data, error } = useLoad<DesignDetail[]>(key, () => Promise.all(designs.map((design) => getDesign(orgSlug, projectSlug, design.id))));

  const t = designMessages();
  if (designs.length === 0) return <p className={styles.note}>{t.noFiles}</p>;
  if (!data) return error ? <p role="alert" className={styles.note}>{errorMessage(error)}</p> : <Skeleton rows={4} />;

  const files = data.flatMap((detail) => detail.files.map((file) => ({ ...file, design: detail.design })));
  const total = files.reduce((sum, file) => sum + file.bytes, 0);

  return (
    <div className={styles.files}>
      <p className={styles.note}>
        {t.files(files.length, kilobytes(total))}
      </p>
      <ul className={styles.fileList}>
        {files.map((file) => (
          <li key={`${file.design.id}/${file.path}`}>
            <button type="button" className={styles.file} onClick={() => onOpen(file.design.id, file.path)}>
              <span className={styles.path}>{file.path}</span>
              <span className={styles.meta}>{kilobytes(file.bytes)}</span>
              <span className={styles.meta}>
                {file.design.title} · v{file.version}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
