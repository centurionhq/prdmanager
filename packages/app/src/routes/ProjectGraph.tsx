/**
 * `/o/:orgSlug/p/:projectSlug/arbol/:id?`, the features explorer (SDD-187, PRD-049): the recorte on top, the
 * BC → PRD → FR tree on the left and the story of the selected feature on the right. The selected id lives in
 * the path and the filters in the query, so the URL opens the same view anywhere.
 */
import { Fragment, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useHref, useNavigate, useParams, useSearchParams } from 'react-router';
import type { DriftIssueDto } from '@prdm/contracts';
import { can } from '@prdm/contracts';
import { getDriftIssues, getMetrics, getTree } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiQuery } from '../api/use-api-query.js';
import { Button, EmptyState, ErrorState, FeatureDetail, FeatureTree, PageHeader, Skeleton } from '../components/index.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { ExplorerHeader } from './arbol/ExplorerHeader.js';
import { describeFilters, filterHierarchy, projectProportion, readFilters, writeFilters, type FeatureFilters } from './arbol/feature-filters.js';
import { buildHierarchy } from './arbol/feature-hierarchy.js';
import styles from './ProjectGraph.module.css';
import { useProjectShellContext } from './ProjectShell.js';

const TITLE = 'Árbol de features';

export function ProjectGraph(): ReactElement {
  const { orgSlug, projectSlug, project, subject } = useProjectShellContext();
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [collapseSignal, setCollapseSignal] = useState(0);
  const filters = useMemo(() => readFilters(searchParams), [searchParams]);
  const scope = `${orgSlug}:${projectSlug}`;
  useDocumentTitle(TITLE);

  const tree = useApiQuery(`tree:${scope}`, () => getTree(orgSlug, projectSlug, { scope: 'features' }).then((response) => response.forest), [scope]);
  const metrics = useApiQuery(`metrics:${scope}`, () => getMetrics(orgSlug, projectSlug), [scope], () => false);
  const drift = useApiQuery<readonly DriftIssueDto[]>(`drift-issues:${scope}`, () => getDriftIssues(orgSlug, projectSlug), [scope]);

  // Frontend and backend deploy apart and the response is not validated: an older server does not send
  // `orphanFeatures`, and then there is no code marker and no filter.
  const orphanRefs = useMemo(() => {
    const orphans = metrics.data?.traceability.orphanFeatures;
    return Array.isArray(orphans) ? new Set(orphans.map((feature) => feature.id)) : null;
  }, [metrics.data]);
  const driftData = useMemo(() => (drift.data ? new Set(drift.data.flatMap((issue) => issue.featureIds)) : null), [drift.data]);
  const driftRefs = useMemo(() => driftData ?? new Set<string>(), [driftData]);

  const hierarchy = useMemo(() => buildHierarchy(tree.data ?? []), [tree.data]);
  const data = useMemo(() => ({ driftRefs: driftData, orphanRefs }), [driftData, orphanRefs]);
  const result = useMemo(() => filterHierarchy(hierarchy, filters, data), [hierarchy, filters, data]);
  const recorte = describeFilters(filters, data);
  const filtering = recorte.length > 0;

  // The first selection waits for the data its filters need.
  const waiting = (filters.drift !== null && drift.status === 'cargando') || (filters.sinCodigo && metrics.status === 'cargando');
  const selectedRef = id ?? (waiting ? undefined : result.matches[0]);
  const search = searchParams.toString();
  const treeHref = (ref: string): string => `/o/${orgSlug}/p/${projectSlug}/arbol/${ref}${search ? `?${search}` : ''}`;

  const selectedHref = useHref(selectedRef ? treeHref(selectedRef) : '');

  // So that copying the URL works: what is shown is what it names.
  useEffect(() => {
    if (!id && selectedRef) void navigate(treeHref(selectedRef), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the missing id is filled in.
  }, [id, selectedRef]);

  function changeFilters(patch: Partial<FeatureFilters>): void {
    setSearchParams((previous) => writeFilters(previous, patch), { replace: true });
  }

  if (tree.status === 'cargando') {
    return (
      <div className={styles.page}>
        <PageHeader title={TITLE} />
        <p role="status">Cargando el árbol de features…</p>
        <div aria-hidden="true">
          <Skeleton rows={8} />
        </div>
      </div>
    );
  }

  if (tree.status === 'error') {
    return (
      <div className={styles.page}>
        <PageHeader title={TITLE} />
        <ErrorState title="No pudimos cargar el árbol" body={errorMessage(tree.error)} onRetry={tree.retry} />
      </div>
    );
  }

  if (hierarchy.initiatives.length + hierarchy.unassigned.length === 0) {
    return (
      <div className={styles.page}>
        <PageHeader title={TITLE} />
        <EmptyState title="Todavía no hay features" body="Cuando el proyecto tenga al menos una feature, va a aparecer acá." />
      </div>
    );
  }

  const treeProps = {
    selectedRef: selectedRef ?? '',
    driftRefs,
    orphanRefs,
    collapseSignal,
    expandAll: filtering,
    onSelect: (ref: string) => void navigate(treeHref(ref)),
  };
  const { initiatives, unassigned } = result.hierarchy;

  return (
    <div className={styles.page}>
      <PageHeader
        title={TITLE}
        subtitle={
          selectedRef ? (
            <>
              Este recorrido: <code className={`id ${styles.link}`}>{`${window.location.origin}${selectedHref}`}</code>
            </>
          ) : undefined
        }
      />
      <ExplorerHeader
        filters={filters}
        onChange={changeFilters}
        recorte={recorte}
        matchCount={result.matches.length}
        proportion={projectProportion(hierarchy, orphanRefs)}
        hasDriftData={driftData !== null}
        hasCodeData={orphanRefs !== null}
      />
      {drift.status === 'error' && filters.drift ? (
        <p role="status" className={styles.notice}>
          No pudimos leer el drift, así que el filtro «{filters.drift} drift» no se aplicó.{' '}
          <Button variant="ghost" size="sm" onClick={() => changeFilters({ drift: null })}>
            Quitar el filtro de drift
          </Button>
        </p>
      ) : null}
      <div className={styles.explorer}>
        <section className={styles.list} aria-label="BC, PRD y FR">
          <div className={styles.listHead}>
            <h2 className={styles.listTitle}>BC → PRD → FR</h2>
            <Button variant="ghost" size="sm" onClick={() => setCollapseSignal((value) => value + 1)}>
              Contraer todo
            </Button>
          </div>
          {initiatives.length > 0 ? <FeatureTree {...treeProps} forest={initiatives} /> : null}
          {unassigned.length > 0 ? (
            <>
              <h2 className={`${styles.listTitle} ${styles.groupTitle}`}>Sin iniciativa (BC)</h2>
              {/* One tree per kind, so that two types are never level with each other. */}
              {[...new Set(unassigned.map((node) => node.kind ?? ''))].map((kind) => (
                <Fragment key={kind}>
                  <h3 className={`${styles.listTitle} ${styles.subTitle}`}>{kind}</h3>
                  <FeatureTree {...treeProps} forest={unassigned.filter((node) => (node.kind ?? '') === kind)} label={`Sin iniciativa (BC) · ${kind}`} />
                </Fragment>
              ))}
            </>
          ) : null}
          {initiatives.length + unassigned.length === 0 && !waiting ? (
            <EmptyState
              title="Ninguna feature entra en este recorte."
              body="Quitá los filtros para volver a ver el árbol completo."
              action={{ label: 'Limpiar el recorte', onClick: () => changeFilters({ tipo: null, estado: null, drift: null, q: '', sinCodigo: false }) }}
            />
          ) : null}
        </section>
        {selectedRef ? (
          <FeatureDetail
            key={selectedRef}
            orgSlug={orgSlug}
            projectSlug={projectSlug}
            featureId={selectedRef}
            githubRepository={project.settings.github_repository}
            driftRefs={driftRefs}
            driftIssues={drift.data ?? null}
            orphanRefs={orphanRefs}
            canClose={can(subject, 'close_feature')}
            canForceClose={can(subject, 'force_close_feature')}
            treeHref={treeHref}
            onClosed={tree.retry}
          />
        ) : (
          <p role="status" className={styles.noSelection}>
            {waiting ? 'Cargando…' : 'Ninguna feature seleccionada. El árbol no tiene filas con estos filtros, así que no hay detalle para mostrar.'}
          </p>
        )}
      </div>
    </div>
  );
}
