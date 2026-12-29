import type { ReactElement } from 'react';
import { Link } from 'react-router';
import type { SuccessMetricsDto } from '@prdm/contracts';
import { COUNT_FORMATTER, formatInstant } from './format.js';
import styles from './KpiStrip.module.css';
import { documentHref } from '../../lib/document-href.js';

type Efficiency = SuccessMetricsDto['agentHumanEfficiency'];
type UnmeasuredOrder = Efficiency['unmeasured']['workOrders'][number];

const UNMEASURED_REASON_COPY: Readonly<Record<string, string>> = {
  missing_claim: 'sin fecha de reclamo',
  missing_completion: 'sin fecha de cierre',
  invalid_timestamp: 'fecha inválida',
  negative_duration: 'cierre anterior al reclamo',
};

interface UnmeasuredNoteProps {
  readonly efficiency: Efficiency;
  readonly orgSlug: string;
  readonly projectSlug: string;
}

/**
 * WO-672 (SDD-081 D7): says how many completed orders the median leaves out and lists them. Read defensively
 * (the response is not validated at runtime and front/back deploy separately): no `unmeasured`, a non-numeric
 * `total` or `total === 0` render nothing; a missing list renders only the context line.
 */
export function UnmeasuredNote({ efficiency, orgSlug, projectSlug }: UnmeasuredNoteProps): ReactElement | null {
  const unmeasured = efficiency.unmeasured as Efficiency['unmeasured'] | undefined;
  const total = unmeasured?.total;
  if (typeof total !== 'number' || !(total > 0)) return null;
  const orders: readonly UnmeasuredOrder[] | null = Array.isArray(unmeasured?.workOrders) ? unmeasured.workOrders : null;

  return (
    <>
      <span className={styles.kpiLabel}>
        {COUNT_FORMATTER.format(total)} de {COUNT_FORMATTER.format(efficiency.completedWorkOrders)} órdenes sin medición
      </span>
      {orders ? (
        <details className={styles.unmeasuredDetails}>
          <summary className={styles.unmeasuredSummary}>{total === 1 ? 'Ver la 1 orden' : `Ver las ${COUNT_FORMATTER.format(total)} órdenes`}</summary>
          <ul className={styles.unmeasuredList} aria-label="Órdenes sin medición">
            {orders.map((order) => (
              <li key={order.id} className={styles.unmeasuredRow}>
                <Link className={`id ${styles.unmeasuredId}`} to={documentHref(orgSlug, projectSlug, order.id)}>
                  {order.id}
                </Link>
                <span>{UNMEASURED_REASON_COPY[order.reason] ?? order.reason}</span>
                <span className={styles.unmeasuredDates}>
                  reclamo {formatInstant(order.claimedAt)} · cierre {formatInstant(order.completedAt)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
