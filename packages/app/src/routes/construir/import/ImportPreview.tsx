/**
 * What an import brought, on the canvas while its card waits (canvas `Construir-Importar.dc.html`): drawn only
 * by the isolated preview origin, never in Centurion's own document.
 */
import type { ReactElement } from 'react';
import type { ImportedCard } from '@prdm/contracts';
import { requestImportPreview } from '../../../api/attachments.js';
import { errorMessage } from '../../../api/error-message.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { useLoad } from '../use-load.js';
import styles from './Import.module.css';
import { exchangeMessages } from '../export/exchange.messages.js';

export interface ImportPreviewProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly conversationId: string;
  readonly card: ImportedCard;
}

export function ImportPreview({ orgSlug, projectSlug, conversationId, card }: ImportPreviewProps): ReactElement {
  const preview = useLoad(card.id, () => requestImportPreview(orgSlug, projectSlug, conversationId));
  const t = exchangeMessages();
  return (
    <section aria-label={t.importedPreview} className={styles.preview}>
      <h2 className={styles.heading}>{t.importedPreview}</h2>
      {preview.dataKey === card.id && preview.data ? (
        <iframe className={styles.frame} title={t.isolatedPreview(card.title)} src={preview.data.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      ) : preview.error ? (
        <p role="alert">{errorMessage(preview.error)}</p>
      ) : (
        <Skeleton rows={4} />
      )}
      <h3 className={styles.heading}>{t.beforeImporting}</h3>
      {card.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </section>
  );
}
