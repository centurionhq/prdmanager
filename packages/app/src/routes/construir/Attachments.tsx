/** What was not attached, in the thread, and what is, among the files (canvas `Construir-Importar-Adjuntos.dc.html`). */
import type { ReactElement } from 'react';
import type { AttachmentView } from '../../api/attachments.js';
import styles from './CanvasTabs.module.css';
import type { Refused } from './use-attachments.js';
import { construirMessages } from './construir.messages.js';

export function AttachmentNotice({ refused, unreadable }: { readonly refused: readonly Refused[]; readonly unreadable: readonly string[] }): ReactElement | null {
  if (refused.length === 0 && unreadable.length === 0) return null;
  const t = construirMessages();
  return (
    <div role="alert" className={styles.notice}>
      {refused.length > 0 ? (
        <>
          <strong>{t.notAttached(refused.length)}</strong>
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
        <p key={name}>{t.unreadable(name)}</p>
      ))}
    </div>
  );
}

const detail = (file: AttachmentView): string => {
  if (file.width && file.height) return `${file.width} × ${file.height}`;
  const size = `${Math.max(1, Math.round(file.bytes / 1024))} KB`;
  if (file.type !== 'application/pdf') return size;
  return file.readable ? construirMessages().textExtracted(size) : construirMessages().couldNotRead;
};

export function AttachedFiles({ files }: { readonly files: readonly AttachmentView[] }): ReactElement | null {
  if (files.length === 0) return null;
  return (
    <ul className={styles.fileList} aria-label={construirMessages().attachments}>
      {files.map((file) => (
        <li key={file.id} className={styles.file}>
          <span className={styles.path}>{file.name}</span>
          <span className={styles.meta}>{construirMessages().attachment(detail(file))}</span>
        </li>
      ))}
    </ul>
  );
}
