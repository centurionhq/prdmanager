/**
 * `/o/:orgSlug/p/:projectSlug` index route (Centurion Factory "Planta", originally SDD-012, WO-354): the
 * success-metrics strip (`getMetrics`, `./planta/KpiStrip.tsx`), the entry band and the line
 * (`getLineBoard`, `./planta/PlantaLine.tsx`), in that order (PRD-045 R7, SDD-143 D10). The sidebar is
 * `ProjectShell`'s own `AppShell`; this route only renders its content.
 */
import type { ReactElement } from 'react';
import { getLineBoard, getMetrics } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiQuery } from '../api/use-api-query.js';
import { EmptyState, ErrorState, PageHeader, Skeleton } from '../components/index.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { ProfileBand } from './inicio/ProfileBand.js';
import { KpiStrip } from './planta/KpiStrip.js';
import { PlantaLine } from './planta/PlantaLine.js';
import styles from './Planta.module.css';
import { useProjectShellContext } from './ProjectShell.js';

export function Planta(): ReactElement {
  const { orgSlug, projectSlug, project } = useProjectShellContext();
  useDocumentTitle('Planta');

  const lineBoardQuery = useApiQuery(
    `line-board:${orgSlug}:${projectSlug}`,
    () => getLineBoard(orgSlug, projectSlug),
    [orgSlug, projectSlug],
    (data) => data.features.length === 0,
  );
  const metricsQuery = useApiQuery(`metrics:${orgSlug}:${projectSlug}`, () => getMetrics(orgSlug, projectSlug), [orgSlug, projectSlug], () => false);
  const lineBoard = lineBoardQuery.status === 'vacio' ? undefined : lineBoardQuery.data;

  return (
    <div className={styles.page}>
      <PageHeader title="Planta" />

      {lineBoard ? (
        <KpiStrip
          metrics={metricsQuery.data}
          status={metricsQuery.status}
          error={metricsQuery.error}
          onRetry={metricsQuery.retry}
          awaitingFirstReport={project.awaitingFirstReport}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
        />
      ) : null}

      {/* SDD-051: the entry band depends only on the shell's context, never on the line's data, so it is
          always there -- including while the line loads, if it fails, and above the empty state, which is
          exactly when someone most needs to be told where to start. */}
      <ProfileBand />

      {lineBoardQuery.status === 'cargando' ? <Skeleton rows={6} /> : null}

      {lineBoardQuery.status === 'error' ? <ErrorState title="No pudimos cargar la planta" body={errorMessage(lineBoardQuery.error)} onRetry={lineBoardQuery.retry} /> : null}

      {lineBoardQuery.status === 'vacio' ? <EmptyState title="Todavía no hay features en la línea" /> : null}

      {lineBoard ? <PlantaLine orgSlug={orgSlug} projectSlug={projectSlug} lineBoard={lineBoard} /> : null}
    </div>
  );
}
