/**
 * The catalog beside the conversation (WO-1033, PRD-046 R15, canvas `Construir-Catalogo.dc.html`): every
 * skill, template and prompt with its state, and why one is not offered.
 */
import { useState, type ReactElement } from 'react';
import type { CatalogDetail, CatalogEntry, CatalogType } from '@prdm/contracts';
import { getCatalog, getCatalogDetail } from '../../../api/catalog.js';
import { errorMessage } from '../../../api/error-message.js';
import { Button, EmptyState, ErrorState, FilterChips, SearchField, Skeleton } from '../../../components/index.js';
import { useLoad } from '../use-load.js';
import { keyOf, plain, STATUS_LABELS, TYPE_LABELS } from './labels.js';
import styles from './Catalog.module.css';

export interface CatalogListProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** Changes when the catalog may have changed, so it is read again. */
  readonly version?: number;
}

const FILTERS = [
  { value: 'all', label: 'Todo' },
  { value: 'skill', label: 'Skills' },
  { value: 'template', label: 'Plantillas' },
  { value: 'prompt', label: 'Prompts' },
];

function Detail({ orgSlug, projectSlug, type, id, onClose }: { readonly orgSlug: string; readonly projectSlug: string; readonly type: CatalogType; readonly id: string; readonly onClose: () => void }): ReactElement {
  const key = `${type}/${id}`;
  const loaded = useLoad<CatalogDetail>(key, () => getCatalogDetail(orgSlug, projectSlug, type, id));
  if (loaded.dataKey !== key || !loaded.data) return loaded.error ? <ErrorState title="No pudimos cargar la ficha" body={errorMessage(loaded.error)} onRetry={onClose} /> : <Skeleton rows={3} />;
  const { entry, note, attribution } = loaded.data;
  return (
    <section aria-label={`Ficha ${entry.name}`} className={styles.detail}>
      <div className={styles.row}>
        <h2 className={styles.heading}>{entry.name}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cerrar
        </Button>
      </div>
      <p className={styles.status}>{STATUS_LABELS[entry.status]}</p>
      {entry.when ? <p>{entry.when}</p> : null}
      <p>{note}</p>
      {entry.reason ? <p>{entry.reason}</p> : null}
      {entry.tools.length > 0 ? <p className={styles.meta}>Herramientas que pide: {entry.tools.join(', ')}</p> : null}
      {attribution ? (
        <p className={styles.meta}>
          Autor: {attribution.author} · Licencia: {attribution.license} · {attribution.source}
        </p>
      ) : null}
    </section>
  );
}

export function CatalogList({ orgSlug, projectSlug, version = 0 }: CatalogListProps): ReactElement {
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [unavailable, setUnavailable] = useState(false);
  const [open, setOpen] = useState<CatalogEntry | null>(null);
  const key = `${orgSlug}/${projectSlug}/${version}/${attempt}`;
  const loaded = useLoad(key, () => getCatalog(orgSlug, projectSlug));

  if (loaded.error && loaded.dataKey !== key) return <ErrorState title="No se pudo cargar el catálogo" body={errorMessage(loaded.error)} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!loaded.data) return <Skeleton rows={4} />;
  if (open) return <Detail orgSlug={orgSlug} projectSlug={projectSlug} type={open.type} id={open.id} onClose={() => setOpen(null)} />;

  const wanted = plain(query.trim());
  const matches = loaded.data.entries.filter((entry) => (filter === 'all' || entry.type === filter) && (!wanted || plain(`${entry.name} ${entry.when} ${entry.tools.join(' ')}`).includes(wanted)));
  // A search that only finds what is not offered says so before listing it.
  const noneReady = wanted !== '' && !unavailable && matches.length > 0 && matches.every((entry) => entry.status !== 'ready');

  return (
    <section aria-label="Catálogo" className={styles.pane}>
      <SearchField
        label="Buscar en el catálogo"
        placeholder="Buscar en el catálogo"
        value={query}
        onChange={(next) => {
          setQuery(next);
          setUnavailable(false);
        }}
      />
      <FilterChips label="Tipo de ficha" options={FILTERS} value={filter} onChange={setFilter} />
      {noneReady ? (
        <EmptyState title={`Nada con «${query.trim()}» entre las listas`} body={`Hay ${matches.length} fichas, ninguna disponible.`} action={{ label: 'Ver no disponibles', onClick: () => setUnavailable(true) }} />
      ) : matches.length === 0 ? (
        <EmptyState title={wanted ? `Nada con «${query.trim()}»` : 'Todavía no hay fichas'} body="Probá con otra palabra o con otro tipo." />
      ) : (
        <ul className={styles.list}>
          {matches.map((entry) => (
            <li key={keyOf(entry)} className={styles.item}>
              <span className={styles.text}>
                {entry.name}
                <span className={styles.meta}>
                  {TYPE_LABELS[entry.type]}
                  {entry.when ? ` · ${entry.when}` : ''}
                </span>
              </span>
              <span className={entry.status === 'ready' ? styles.ready : styles.status}>{STATUS_LABELS[entry.status]}</span>
              <Button variant="ghost" size="sm" aria-label={`Ver ${entry.name}`} onClick={() => setOpen(entry)}>
                Ver
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
