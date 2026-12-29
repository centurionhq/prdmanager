/** What was not attached, in the thread, and what is, among the files (canvas `Construir-Importar-Adjuntos.dc.html`). */
import type { ReactElement } from 'react';
import type { AttachmentView } from '../../api/attachments.js';
import styles from './CanvasTabs.module.css';
import type { Refused } from './use-attachments.js';

export function AttachmentNotice({ refused, unreadable }: { readonly refused: readonly Refused[]; readonly unreadable: readonly string[] }): ReactElement | null {
  if (refused.length === 0 && unreadable.length === 0) return null;
  return (
    <div role="alert" className={styles.notice}>
      {refused.length > 0 ? (
        <>
          <strong>{refused.length === 1 ? '1 archivo no se adjuntó' : `${refused.length} archivos no se adjuntaron`}</strong>
          <ul>
            {refused.map(({ name, reason }) => (
              <li key={name}>
                {name}: {reason}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {unreadable.map((name) => (
        <p key={name}>No se pudo leer «{name}». Está dañado o es demasiado grande. El resto sigue adjunto.</p>
      ))}
    </div>
  );
}

const detail = (file: AttachmentView): string => {
  if (file.width && file.height) return `${file.width} × ${file.height}`;
  const size = `${Math.max(1, Math.round(file.bytes / 1024))} KB`;
  if (file.type !== 'application/pdf') return size;
  return file.readable ? `texto extraído · ${size}` : 'no se pudo leer';
};

export function AttachedFiles({ files }: { readonly files: readonly AttachmentView[] }): ReactElement | null {
  if (files.length === 0) return null;
  return (
    <ul className={styles.fileList} aria-label="Adjuntos">
      {files.map((file) => (
        <li key={file.id} className={styles.file}>
          <span className={styles.path}>{file.name}</span>
          <span className={styles.meta}>adjunto · {detail(file)}</span>
        </li>
      ))}
    </ul>
  );
}
