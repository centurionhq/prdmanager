import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';
import type { SuccessMetricsDto } from '@prdm/contracts';
import { CommitsKpi, type CommitKpiKind } from './CommitsKpi.js';
import { CommitsScopeNote } from './CommitsScopeNote.js';
import { COUNT_FORMATTER, formatCommitRefsPercent, formatMedianResolution, formatPercent } from './format.js';
import { KpiCell, type KpiCellProps } from './KpiCell.js';
import { missingTracedCopy, readBusinessCaseBreakdown, readByClass, readCommitsWindow, readPositiveTotal, readUntracedCommits } from './kpi-read.js';
import { SlowOrdersNote } from './SlowOrdersNote.js';
import { UnmeasuredNote } from './UnmeasuredNote.js';
import styles from './KpiStrip.module.css';

interface KpiItemsProps {
  readonly metrics: SuccessMetricsDto;
  readonly orgSlug: string;
  readonly projectSlug: string;
}

export function KpiItems({ metrics, orgSlug, projectSlug }: KpiItemsProps): ReactElement {
  const { featuresTotal, featuresTraced } = metrics.traceability;
  // SDD-079 D4: la invariante del servidor es featuresTraced + orphanFeatures.length === featuresTotal.
  // El faltante es la MISMA lista que filtra el Árbol, así que el número de acá y el del chip coinciden.
  // El frontend y el backend se despliegan por separado: `orphanFeatures` es requerido en el contrato,
  // pero la respuesta no se valida en runtime, así que un server anterior a WO-665 no lo manda. Se lee
  // defensivo: sin la lista no se puede afirmar cuánto falta, así que el KPI muestra sólo el ratio.
  const orphanFeatures = Array.isArray(metrics.traceability.orphanFeatures) ? metrics.traceability.orphanFeatures : null;
  const missing = orphanFeatures?.length ?? null;
  const ratio = `${featuresTraced}/${featuresTotal}`;
  const treeHref = `/o/${orgSlug}/p/${projectSlug}/arbol?sinCodigo=1`;
  // WO-742 (SDD-102 D5): the denominator is the Feature Tree, so the Business Case is named with the KPI it is
  // left out of. The line only exists when the payload carries the breakdown (WO-741).
  const businessCase = readBusinessCaseBreakdown(metrics.traceability);
  const businessCaseLine = businessCase ? (
    <span className={styles.kpiLabel}>
      Business case: {businessCase.traced}/{businessCase.total}, fuera del denominador
    </span>
  ) : null;

  const plain = (value: string): ReactNode => <span className={`num ${styles.kpiValue}`}>{value}</span>;
  const short = (text: string): ReactNode => <span className={styles.kpiLabel}>{text}</span>;

  const traced: { readonly value: ReactNode; readonly summary: ReactNode } =
    featuresTotal === 0
      ? { value: plain('Sin datos'), summary: null }
      : missing === null
        ? { value: plain(ratio), summary: null }
        : missing === 0
          ? { value: plain(ratio), summary: short('Todas trazadas') }
          : {
              value: (
                <Link
                  className={`num ${styles.kpiValue}`}
                  to={treeHref}
                  aria-label={`${featuresTraced} de ${featuresTotal} features del Árbol trazadas; ${missingTracedCopy(missing)}`}
                >
                  {ratio}
                </Link>
              ),
              summary: short(`faltan ${missing}`),
            };

  const efficiency = metrics.agentHumanEfficiency;
  const unmeasuredTotal = readPositiveTotal(efficiency.unmeasured);
  const hasMedianDetail = unmeasuredTotal !== null || readPositiveTotal(efficiency.slowest) !== null;
  const untraced = readUntracedCommits(metrics.traceability);
  const { commitsTotal } = metrics.traceability;
  const commitsWindow = readCommitsWindow(metrics.traceability);
  const commitsByClass = readByClass(untraced);
  const commitKpi = (kind: CommitKpiKind, label: string, count: number, percent: string): ReactNode => (
    <CommitsKpi kind={kind} label={label} ratio={`${count}/${commitsTotal}`} percent={percent} commitsTotal={commitsTotal} untraced={untraced} />
  );
  const items: readonly KpiCellProps[] = [
    {
      label: 'Resolución mediana de una orden',
      value: plain(formatMedianResolution(efficiency.medianResolutionHours)),
      summary: unmeasuredTotal === null ? null : short(`${COUNT_FORMATTER.format(unmeasuredTotal)} ${unmeasuredTotal === 1 ? 'orden' : 'órdenes'} sin medición`),
      detail: hasMedianDetail ? (
        <>
          <UnmeasuredNote efficiency={efficiency} orgSlug={orgSlug} projectSlug={projectSlug} />
          <SlowOrdersNote efficiency={efficiency} orgSlug={orgSlug} projectSlug={projectSlug} />
        </>
      ) : null,
    },
    { label: 'Código sincronizado', value: plain(formatPercent(metrics.systemIntegrity.syncedPercent)), summary: null, detail: null },
    { label: 'Features trazadas', value: traced.value, summary: traced.summary, detail: businessCaseLine },
    {
      label: 'Commits trazados',
      value: commitKpi('traced', 'Commits trazados', metrics.traceability.commitsTraced, formatPercent(metrics.traceability.commitPercent)),
      summary: null,
      detail: commitsTotal === 0 ? null : <CommitsScopeNote commitsTotal={commitsTotal} window={commitsWindow} byClass={commitsByClass} />,
    },
    { label: 'Commits con Refs', value: commitKpi('with_refs', 'Commits con Refs', metrics.traceability.commitsWithRefs, formatCommitRefsPercent(metrics.traceability)), summary: null, detail: null },
  ];

  return (
    <section aria-label="Indicadores de la planta" className={styles.kpiStrip}>
      {items.map((item) => (
        <KpiCell key={item.label} {...item} />
      ))}
    </section>
  );
}
