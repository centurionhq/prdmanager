import type { ReactElement } from 'react';
import { Link } from 'react-router';
import type { SuccessMetricsDto } from '@prdm/contracts';
import { formatCount, formatInstant } from './format.js';
import styles from './KpiStrip.module.css';
import { documentHref } from '../../lib/document-href.js';
import { kpiMessages } from './kpi.messages.js';

type Efficiency = SuccessMetricsDto['agentHumanEfficiency'];
type UnmeasuredOrder = Efficiency['unmeasured']['workOrders'][number];

/** A reason this UI doesn't know yet is shown as sent: no copy is invented for it (WO-672). */
function reasonCopy(reason: string): string {
  const { reasons } = kpiMessages().unmeasured;
  return Object.hasOwn(reasons, reason) ? reasons[reason as keyof typeof reasons] : reason;
}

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

  const t = kpiMessages().unmeasured;

  return (
    <>
      <span className={styles.kpiLabel}>
        {t.of(formatCount(total), formatCount(efficiency.completedWorkOrders))}
      </span>
      {orders ? (
        <details className={styles.unmeasuredDetails}>
          <summary className={styles.unmeasuredSummary}>{kpiMessages().viewOrders(formatCount(total), total === 1)}</summary>
          <ul className={styles.unmeasuredList} aria-label={t.list}>
            {orders.map((order) => (
              <li key={order.id} className={styles.unmeasuredRow}>
                <Link className={`id ${styles.unmeasuredId}`} to={documentHref(orgSlug, projectSlug, order.id)}>
                  {order.id}
                </Link>
                <span>{reasonCopy(order.reason)}</span>
                <span className={styles.unmeasuredDates}>
                  {t.dates(formatInstant(order.claimedAt), formatInstant(order.completedAt))}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
