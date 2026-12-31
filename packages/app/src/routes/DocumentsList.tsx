/**
 * `/o/:orgSlug/p/:projectSlug/documents` (SDD-013 §"Documentos"): every document in the project —
 * searchable by id/título, filterable by tipo/estado de flujo, sortable by column — plus, gated to
 * `edit_document`, "Nuevo documento" (to Construir, WO-1185) and «Crear a mano».
 * Ports `Documentos.dc.html` onto real data via `useProjectShellContext`
 * (the project's real role, never a simulated one) and `useApiQuery` (WO-349).
 */
import { useEffect, useState, type ReactElement } from 'react';
import {
  can,
  construirDocumentKindSchema,
  DOCUMENT_KINDS,
  DOCUMENT_WORKFLOW_STATES,
  type DocumentKind,
  type DocumentSummary,
  type DocumentWorkflowState,
} from '@prdm/contracts';
import { useNavigate } from 'react-router';
import { relativeDate } from '../lib/relative-date.js';
import { listDocuments } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiQuery } from '../api/use-api-query.js';
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FilterChips,
  IdTag,
  PageHeader,
  SearchField,
  Skeleton,
  StatusBadge,
  type DataTableColumn,
} from '../components/index.js';
import { projectBasePath } from '../components/shell/project-nav.js';
import { searchItems, sortItems, type SortState } from '../lib/filter-sort.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useProjectShellContext } from './ProjectShell.js';
import { documentoMessages } from './documento/documento.messages.js';
import { NewDocumentModal } from './new-document-modal.js';
import styles from './DocumentsList.module.css';
import { documentHref } from '../lib/document-href.js';

const PAGE_SIZE = 10;

function kindOptions(): { value: string; label: string }[] {
  return [{ value: '', label: documentoMessages().all }, ...DOCUMENT_KINDS.map((kind) => ({ value: kind, label: kind }))];
}

function columns(orgSlug: string, projectSlug: string): readonly DataTableColumn<DocumentSummary>[] {
  const t = documentoMessages();
  return [
    {
      key: 'docId',
      header: t.colId,
      render: (row) => <IdTag id={row.docId} />,
      sortValue: (row) => row.docId,
      rowLink: (row) => documentHref(orgSlug, projectSlug, row.docId),
    },
    { key: 'kind', header: t.colKind, render: (row) => t.kinds[row.kind], sortValue: (row) => t.kinds[row.kind] },
    { key: 'title', header: t.colTitle, render: (row) => row.title, sortValue: (row) => row.title },
    {
      key: 'workflowState',
      header: t.colState,
      render: (row) => <StatusBadge kind="workflow" status={row.workflowState} />,
      sortValue: (row) => t.states[row.workflowState],
    },
    {
      key: 'updatedAt',
      header: t.colUpdated,
      align: 'end',
      render: (row) => relativeDate(row.updatedAt),
      sortValue: (row) => row.updatedAt,
    },
  ];
}

export function DocumentsList(): ReactElement {
  const { orgSlug, projectSlug, project, subject } = useProjectShellContext();
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<DocumentKind | ''>('');
  const [stateFilter, setStateFilter] = useState<DocumentWorkflowState | ''>('');
  const [sort, setSort] = useState<SortState<string>>({ key: 'updatedAt', direction: 'desc' });
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const t = documentoMessages();
  useDocumentTitle(t.documents);
  const navigate = useNavigate();

  const query = useApiQuery(
    `documents:${orgSlug}:${projectSlug}:${kindFilter}:${stateFilter}`,
    () => listDocuments(orgSlug, projectSlug, { kind: kindFilter || undefined, workflowState: stateFilter || undefined }),
    [orgSlug, projectSlug, kindFilter, stateFilter],
  );

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [search, kindFilter, stateFilter]);

  const canCreate = can(subject, 'edit_document');

  function openConstruir(): void {
    const kind = construirDocumentKindSchema.safeParse(kindFilter);
    void navigate(`${projectBasePath(orgSlug, projectSlug)}/construir${kind.success ? `?tipo=${kind.data}` : ''}`);
  }

  const documents = query.data ?? [];
  const searched = searchItems(documents, search, (doc) => [doc.docId, doc.title]);
  const sorted = sortItems(searched, columns(orgSlug, projectSlug).find((c) => c.key === sort.key)?.sortValue ?? (() => undefined), sort.direction);
  const visible = sorted.slice(0, visibleCount);

  return (
    <div className={styles.page}>
      <PageHeader
        title={t.documents}
        subtitle={t.listSubtitle(project.name)}
        actions={
          canCreate ? (
            <>
              <NewDocumentModal orgSlug={orgSlug} projectSlug={projectSlug} filteredKind={kindFilter || undefined} onCreated={() => query.retry()} />
              <Button type="button" variant="primary" onClick={openConstruir}>
                {t.newDocument}
              </Button>
            </>
          ) : undefined
        }
      />

      <div className={styles.filters}>
        <div className={styles.search}>
          <SearchField label={t.search} value={search} onChange={setSearch} placeholder={t.search} hideLabel={false} />
        </div>
        <FilterChips label={t.colKind} options={kindOptions()} value={kindFilter} onChange={(value) => setKindFilter(value as DocumentKind | '')} />
        <div className={styles.stateField}>
          <label htmlFor="documents-filter-state" className={styles.stateLabel}>
            {t.state}
          </label>
          <select
            id="documents-filter-state"
            className={styles.stateSelect}
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value as DocumentWorkflowState | '')}
          >
            <option value="">{t.allStates}</option>
            {DOCUMENT_WORKFLOW_STATES.map((state) => (
              <option key={state} value={state}>
                {t.states[state]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {query.status === 'cargando' && <Skeleton rows={5} />}
      {query.status === 'error' && <ErrorState title={t.loadListError} body={errorMessage(query.error)} onRetry={query.retry} />}
      {query.status === 'vacio' && <EmptyState title={t.empty} />}

      {query.status === 'listo' && (
        <>
          <DataTable
            caption={t.documents}
            columns={columns(orgSlug, projectSlug)}
            rows={visible}
            getRowId={(row) => row.id}
            sort={sort}
            onSortChange={setSort}
            emptyState={<span>{t.noMatches}</span>}
          />
          <div className={styles.footer}>
            <span className={styles.count}>
              {t.count(sorted.length, visible.length)}
            </span>
            {visibleCount < sorted.length && (
              <button type="button" className={styles.stateSelect} onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                {t.showMore(Math.min(PAGE_SIZE, sorted.length - visibleCount))}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
