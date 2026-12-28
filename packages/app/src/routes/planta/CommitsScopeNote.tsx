import type { ReactElement } from 'react';
import { formatDateTime } from '../../lib/format-date.js';
import { COUNT_FORMATTER, SHORT_SHA_LENGTH } from './format.js';
import type { CommitsByClass, ResolvedCommitsWindow } from './kpi-read.js';
import styles from './KpiStrip.module.css';

/** `754 commits del reporte de main@1a2b3c4 del 06/10/2026, 12:00`, or the honest empty when there is no window. */
function formatCommitsWindow(commitsTotal: number, window: ResolvedCommitsWindow | null): string {
  if (window === null) return 'ventana sin fecha';
  return `${COUNT_FORMATTER.format(commitsTotal)} ${commitsTotal === 1 ? 'commit' : 'commits'} del reporte de ${window.branch}@${window.sha.slice(0, SHORT_SHA_LENGTH)} del ${formatDateTime(window.reportedAt)}`;
}

interface CommitsScopeNoteProps {
  readonly commitsTotal: number;
  readonly window: ResolvedCommitsWindow | null;
  readonly byClass: CommitsByClass | null;
}

/**
 * WO-723 (SDD-095 D4/D6): declares the window the commits were computed over and how the untraced gap splits into
 * merges, bookkeeping and code, so a number that moves on every push is readable as "of what, and since when".
 */
export function CommitsScopeNote({ commitsTotal, window, byClass }: CommitsScopeNoteProps): ReactElement {
  return (
    <span className={styles.kpiScope}>
      <span className={styles.kpiLabel}>{formatCommitsWindow(commitsTotal, window)}</span>
      {byClass === null ? null : (
        <span className={`num ${styles.kpiLabel}`}>
          {`${COUNT_FORMATTER.format(byClass.merge)} ${byClass.merge === 1 ? 'merge' : 'merges'}, ${COUNT_FORMATTER.format(byClass.bookkeeping)} bookkeeping, ${COUNT_FORMATTER.format(byClass.code)} de código`}
        </span>
      )}
    </span>
  );
}
