import { useId, useState, type ReactElement, type ReactNode } from 'react';
import styles from './KpiStrip.module.css';
import { kpiMessages } from './kpi.messages.js';

export interface KpiCellProps {
  readonly label: string;
  readonly value: ReactNode;
  /** The short figure that stays beside the value. */
  readonly summary: ReactNode;
  /** The long notes (SDD-143 D11), shown on demand; `null` offers no control. */
  readonly detail: ReactNode;
}

/** One indicator of the compact strip (canvas/PlantaLegible.dc.html). */
export function KpiCell({ label, value, summary, detail }: KpiCellProps): ReactElement {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const t = kpiMessages();

  return (
    <div className={styles.kpiItem}>
      <span className={`${styles.kpiLabel} ${styles.kpiTitle}`}>{label}</span>
      {value}
      {summary}
      {detail === null ? null : (
        <>
          <button type="button" className={styles.detailToggle} aria-expanded={open} aria-controls={panelId} aria-label={t.detailOf(label)} onClick={() => setOpen(!open)}>
            {t.detail}
          </button>
          <div id={panelId} className={styles.kpiDetail} hidden={!open}>
            {detail}
          </div>
        </>
      )}
    </div>
  );
}
