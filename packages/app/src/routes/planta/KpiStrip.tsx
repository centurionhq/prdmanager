/**
 * The Planta's success-metrics strip (`getMetrics`), moved out of `routes/Planta.tsx` by WO-874 (SDD-143 T7).
 * SDD-094 (WO-720): the median KPI also carries the long tail — how many orders took more than a day and
 * its slowest ones, behind a drawer (canvas/PlantaBanda.dc.html).
 */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import type { SuccessMetricsDto } from '@prdm/contracts';
import { errorMessage } from '../../api/error-message.js';
import type { ApiQueryStatus } from '../../api/use-api-query.js';
import { ErrorState, Skeleton } from '../../components/index.js';
import { KpiItems } from './KpiItems.js';
import styles from './KpiStrip.module.css';

interface KpiStripProps {
  readonly metrics: SuccessMetricsDto | undefined;
  readonly status: ApiQueryStatus;
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly awaitingFirstReport: boolean;
  readonly orgSlug: string;
  readonly projectSlug: string;
}

/**
 * SDD-085 D2/D3: the strip owns its loading and failure (a failing `get_metrics` never takes the line down with
 * it) and, awaiting the first CI report, collapses into a single line that points at how to connect.
 */
export function KpiStrip({ metrics, status, error, onRetry, awaitingFirstReport, orgSlug, projectSlug }: KpiStripProps): ReactElement {
  if (status === 'error') {
    return (
      <section aria-label="Indicadores de la planta" className={styles.kpiStrip}>
        <div className={styles.stripPlate}>
          <ErrorState title="No pudimos cargar los indicadores" body={errorMessage(error)} onRetry={onRetry} />
        </div>
      </section>
    );
  }
  if (status === 'cargando' || metrics === undefined) {
    return (
      <section aria-label="Indicadores de la planta" className={styles.kpiStrip}>
        <div className={styles.stripPlate}>
          <Skeleton rows={1} columns={5} />
        </div>
      </section>
    );
  }
  if (awaitingFirstReport) {
    return (
      <section aria-label="Indicadores de la planta" className={styles.kpiStrip}>
        <div className={styles.stripPlate}>
          <p className={styles.kpiFirstReport}>Todavía no hay reporte de CI: los indicadores llegan con el primero</p>
          <Link className={styles.kpiFirstReportLink} to={`/o/${orgSlug}/p/${projectSlug}/construir/developer`}>
            Conectar mi entorno
          </Link>
        </div>
      </section>
    );
  }
  return <KpiItems metrics={metrics} orgSlug={orgSlug} projectSlug={projectSlug} />;
}
