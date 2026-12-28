/**
 * `/o/:orgSlug/p/:projectSlug` index route (Centurion Factory "Planta", originally SDD-012, WO-354;
 * rebuilt on the design system with the seven-station line and BC/PRD row nesting by SDD-024/PRD-011,
 * WO-445): the line board (`getLineBoard`, now `LineBoard` — see `../components/LineBoard/LineBoard.tsx`)
 * plus the success-metrics KPI strip (`getMetrics`). See canvas/Main.dc.html — the sidebar itself is
 * `ProjectShell`'s own `AppShell`, unchanged by this WO; this route only renders the line and the strip.
 * The strip itself lives in `./planta/KpiStrip.tsx` (WO-874).
 */
import type { ReactElement } from 'react';
import { getLineBoard, getMetrics } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiQuery } from '../api/use-api-query.js';
import { EmptyState, ErrorState, LineBoard, PageHeader, Skeleton } from '../components/index.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { ProfileBand } from './inicio/ProfileBand.js';
import { KpiStrip } from './planta/KpiStrip.js';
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

  return (
    <div>
      <PageHeader title="Planta" />

      {/* SDD-051: the entry band depends only on the shell's context, never on the line's data, so it is
          always there -- including while the line loads, if it fails, and above the empty state, which is
          exactly when someone most needs to be told where to start. */}
      <ProfileBand />

      {lineBoardQuery.status === 'cargando' ? <Skeleton rows={6} /> : null}

      {lineBoardQuery.status === 'error' ? <ErrorState title="No pudimos cargar la planta" body={errorMessage(lineBoardQuery.error)} onRetry={lineBoardQuery.retry} /> : null}

      {lineBoardQuery.status === 'vacio' ? <EmptyState title="Todavía no hay features en la línea" /> : null}

      {lineBoardQuery.data && lineBoardQuery.status !== 'vacio' ? (
        <div className={styles.page}>
          <LineBoard orgSlug={orgSlug} projectSlug={projectSlug} lineBoard={lineBoardQuery.data} />
          <KpiStrip
            metrics={metricsQuery.data}
            status={metricsQuery.status}
            error={metricsQuery.error}
            onRetry={metricsQuery.retry}
            awaitingFirstReport={project.awaitingFirstReport}
            orgSlug={orgSlug}
            projectSlug={projectSlug}
          />
        </div>
      ) : null}
    </div>
  );
}
