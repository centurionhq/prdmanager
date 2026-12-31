/** Who cancelled an order, when and why (WO-838/WO-841). An order with none of these fields gets no
 * section. */
import { useId, type ReactElement } from 'react';
import type { WorkOrderContextDto } from '@prdm/contracts';
import { formatDateTime } from '../../lib/format-date.js';
import { ordenesMessages } from './ordenes.messages.js';
import styles from './OrderDrawer.module.css';

export interface CancellationSectionProps {
  readonly workOrder: WorkOrderContextDto['workOrder'];
}

export function CancellationSection({ workOrder }: CancellationSectionProps): ReactElement | null {
  const titleId = useId();
  const t = ordenesMessages();
  const { archiveCategory, archiveReason, archivedBy, archivedAt } = workOrder;
  const cancelled = [archivedBy ? t.cancellation.by(archivedBy) : null, archivedAt ? formatDateTime(archivedAt) : null].filter(Boolean).join(' · ');
  if (!archiveCategory && !archiveReason && !cancelled) return null;

  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.sectionTitle}>
        {t.cancellation.title}
      </h3>
      {cancelled ? <p className={styles.cancellation}>{cancelled}</p> : null}
      {archiveCategory ? <p className={styles.cancellation}>{t.archive.categories[archiveCategory]}</p> : null}
      {archiveReason ? <p className={styles.cancellation}>{archiveReason}</p> : null}
    </section>
  );
}
