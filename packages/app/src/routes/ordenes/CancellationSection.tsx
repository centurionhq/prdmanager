/** Why a cancelled order was cancelled (WO-838/WO-841). Orders archived before categories existed have
 * neither field, and get no section. */
import { useId, type ReactElement } from 'react';
import type { WorkOrderContextDto } from '@prdm/contracts';
import { CATEGORY_LABELS } from './ArchiveFields.js';
import styles from './OrderDrawer.module.css';

export interface CancellationSectionProps {
  readonly workOrder: WorkOrderContextDto['workOrder'];
}

export function CancellationSection({ workOrder }: CancellationSectionProps): ReactElement | null {
  const titleId = useId();
  const { archiveCategory, archiveReason } = workOrder;
  if (!archiveCategory && !archiveReason) return null;

  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.sectionTitle}>
        Cancelación
      </h3>
      {archiveCategory ? <p className={styles.cancellation}>{CATEGORY_LABELS[archiveCategory]}</p> : null}
      {archiveReason ? <p className={styles.cancellation}>{archiveReason}</p> : null}
    </section>
  );
}
