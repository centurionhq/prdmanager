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
import { keyOf, plain, statusLabel, toolName, typeLabel } from './labels.js';
import styles from './Catalog.module.css';
import { catalogMessages } from './catalog.messages.js';

export interface CatalogListProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** Changes when the catalog may have changed, so it is read again. */
  readonly version?: number;
}

function Detail({ orgSlug, projectSlug, type, id, onClose }: { readonly orgSlug: string; readonly projectSlug: string; readonly type: CatalogType; readonly id: string; readonly onClose: () => void }): ReactElement {
  const key = `${type}/${id}`;
  const t = catalogMessages();
  const loaded = useLoad<CatalogDetail>(key, () => getCatalogDetail(orgSlug, projectSlug, type, id));
  if (loaded.dataKey !== key || !loaded.data) return loaded.error ? <ErrorState title={t.detailFailed} body={errorMessage(loaded.error)} onRetry={onClose} /> : <Skeleton rows={3} />;
  const { entry, note, attribution } = loaded.data;
  return (
    <section aria-label={t.detail(entry.name)} className={styles.detail}>
      <div className={styles.row}>
        <h2 className={styles.heading}>{entry.name}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t.close}
        </Button>
      </div>
      <p className={styles.status}>{statusLabel(entry.status)}</p>
      {entry.when ? <p>{entry.when}</p> : null}
      <p>{t.note(note, entry.type, entry.origin, entry.status, /, de (.+), aprobada por un administrador\.$/.exec(note)?.[1] ?? '')}</p>
      {entry.reason ? <p>{t.reason(entry.reason, entry.status)}</p> : null}
      {entry.tools.length > 0 ? <p className={styles.meta}>{t.tools(entry.tools.map(toolName).join(', '))}</p> : null}
      {attribution ? (
        <p className={styles.meta}>
          {t.attribution(attribution.author, attribution.license, attribution.source)}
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
  const t = catalogMessages();

  if (loaded.error && loaded.dataKey !== key) return <ErrorState title={t.loadFailed} body={errorMessage(loaded.error)} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!loaded.data) return <Skeleton rows={4} />;
  if (open) return <Detail orgSlug={orgSlug} projectSlug={projectSlug} type={open.type} id={open.id} onClose={() => setOpen(null)} />;

  const wanted = plain(query.trim());
  const matches = loaded.data.entries.filter((entry) => (filter === 'all' || entry.type === filter) && (!wanted || plain(`${entry.name} ${entry.when} ${typeLabel(entry.type)} ${statusLabel(entry.status)} ${entry.tools.map(toolName).join(' ')}`).includes(wanted)));
  // A search that only finds what is not offered says so before listing it.
  const noneReady = wanted !== '' && !unavailable && matches.length > 0 && matches.every((entry) => entry.status !== 'ready');

  return (
    <section aria-label={t.catalog} className={styles.pane}>
      <SearchField
        label={t.search}
        placeholder={t.search}
        value={query}
        onChange={(next) => {
          setQuery(next);
          setUnavailable(false);
        }}
      />
      <FilterChips label={t.kind} options={[{ value: 'all', label: t.all }, { value: 'skill', label: t.skills }, { value: 'template', label: t.templates }, { value: 'prompt', label: t.prompts }]} value={filter} onChange={setFilter} />
      {noneReady ? (
        <EmptyState title={t.noneReady(query.trim())} body={t.noneReadyBody(matches.length)} action={{ label: t.seeUnavailable, onClick: () => setUnavailable(true) }} />
      ) : matches.length === 0 ? (
        <EmptyState title={wanted ? t.nothing(query.trim()) : t.empty} body={t.tryAnother} />
      ) : (
        <ul className={styles.list}>
          {matches.map((entry) => (
            <li key={keyOf(entry)} className={styles.item}>
              <span className={styles.text}>
                {entry.name}
                <span className={styles.meta}>
                  {typeLabel(entry.type)}
                  {entry.when ? ` · ${entry.when}` : ''}
                </span>
              </span>
              <span className={entry.status === 'ready' ? styles.ready : styles.status}>{statusLabel(entry.status)}</span>
              <Button variant="ghost" size="sm" aria-label={t.viewEntry(entry.name)} onClick={() => setOpen(entry)}>
                {t.view}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
