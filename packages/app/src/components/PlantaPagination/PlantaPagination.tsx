/**
 * The foot of the line (FR-092, SDD-169 D4): the range on screen and only «Anterior» and «Siguiente». Draws
 * nothing when everything fits in one page. At the ends a button is `aria-disabled` rather than `disabled`,
 * so it keeps the keyboard focus of who just paged into the end.
 */
import type { ReactElement } from 'react';
import styles from './PlantaPagination.module.css';

export interface PlantaPaginationProps {
  /** Already within range: `applyPlantaView` brings an URL that points past the end back to the last page. */
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly onPageChange: (page: number) => void;
}

export function PlantaPagination({ page, pageSize, total, onPageChange }: PlantaPaginationProps): ReactElement | null {
  if (total <= pageSize) return null;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const isFirst = page <= 1;
  const isLast = last >= total;

  return (
    <nav aria-label="Páginas de la línea" className={styles.pager}>
      <span className={`num ${styles.range}`} aria-live="polite" aria-atomic="true">
        {first}–{last} de {total} iniciativas
      </span>
      <span className={styles.buttons}>
        <button type="button" className={styles.button} aria-disabled={isFirst} onClick={() => (isFirst ? undefined : onPageChange(page - 1))}>
          Anterior
        </button>
        <button type="button" className={styles.button} aria-disabled={isLast} onClick={() => (isLast ? undefined : onPageChange(page + 1))}>
          Siguiente
        </button>
      </span>
    </nav>
  );
}
