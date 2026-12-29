/**
 * Examples to start from (WO-1034, canvas `Construir-Catalogo-Galeria.dc.html`). Each is drawn in a sandboxed
 * frame from the preview origin (ADR-013): its HTML never enters the app's own page. «Hacer uno igual» asks
 * in the chat.
 */
import { useState, type ReactElement } from 'react';
import type { CatalogEntry } from '@prdm/contracts';
import { getCatalog, previewTemplate } from '../../../api/catalog.js';
import { errorMessage } from '../../../api/error-message.js';
import { Button, EmptyState, ErrorState, Skeleton } from '../../../components/index.js';
import { useLoad } from '../use-load.js';
import styles from './Catalog.module.css';

export interface GalleryProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly version?: number;
  readonly onUse: (template: { id: string; name: string }) => void;
}

function Example({ orgSlug, projectSlug, template, onUse }: Pick<GalleryProps, 'orgSlug' | 'projectSlug' | 'onUse'> & { readonly template: CatalogEntry }): ReactElement {
  const loaded = useLoad(template.id, () => previewTemplate(orgSlug, projectSlug, template.id));
  return (
    <li className={styles.card}>
      <div className={styles.thumb}>
        {loaded.data ? (
          <iframe className={styles.frame} src={loaded.data.url} title={`Ejemplo ${template.name}`} sandbox="allow-scripts" loading="lazy" tabIndex={-1} />
        ) : (
          <p className={styles.meta}>{loaded.error ? 'No se pudo mostrar el ejemplo.' : 'Cargando…'}</p>
        )}
      </div>
      <span className={styles.text}>
        {template.name}
        <span className={styles.meta}>{template.kinds.includes('deck') ? 'Deck' : 'Prototipo'}</span>
      </span>
      <Button size="sm" aria-label={`Hacer uno igual a ${template.name}`} onClick={() => onUse({ id: template.id, name: template.name })}>
        Hacer uno igual
      </Button>
    </li>
  );
}

export function Gallery({ orgSlug, projectSlug, version = 0, onUse }: GalleryProps): ReactElement {
  const [attempt, setAttempt] = useState(0);
  const key = `${orgSlug}/${projectSlug}/${version}/${attempt}`;
  const loaded = useLoad(key, () => getCatalog(orgSlug, projectSlug));

  if (loaded.error && loaded.dataKey !== key) return <ErrorState title="No se pudo cargar la galería" body={errorMessage(loaded.error)} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!loaded.data) return <Skeleton rows={4} />;
  const templates = loaded.data.entries.filter((entry) => entry.type === 'template' && entry.status === 'ready');
  if (templates.length === 0) return <EmptyState title="Todavía no hay ejemplos" body="Guardá un diseño como plantilla pidiéndolo en el chat." />;

  return (
    <section aria-label="Galería" className={styles.pane}>
      <ul className={styles.gallery}>
        {templates.map((template) => (
          <Example key={template.id} orgSlug={orgSlug} projectSlug={projectSlug} template={template} onUse={onUse} />
        ))}
      </ul>
    </section>
  );
}
