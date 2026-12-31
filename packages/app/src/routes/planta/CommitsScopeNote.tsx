import type { ReactElement } from 'react';
import { formatDateTime } from '../../lib/format-date.js';
import { formatCount, SHORT_SHA_LENGTH } from './format.js';
import type { CommitsByClass, ResolvedCommitsWindow } from './kpi-read.js';
import styles from './KpiStrip.module.css';
import { kpiMessages } from './kpi.messages.js';

/** `754 commits del reporte de main@1a2b3c4 del 06/10/2026, 12:00`, or the honest empty when there is no window. */
function formatCommitsWindow(commitsTotal: number, window: ResolvedCommitsWindow | null): string {
  const t = kpiMessages().scope;
  if (window === null) return t.noWindow;
  const ref = `${window.branch}@${window.sha.slice(0, SHORT_SHA_LENGTH)}`;
  return t.window(formatCount(commitsTotal), commitsTotal === 1, ref, formatDateTime(window.reportedAt));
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
          {kpiMessages().scope.byClass(formatCount(byClass.merge), byClass.merge === 1, formatCount(byClass.bookkeeping), formatCount(byClass.code))}
        </span>
      )}
    </span>
  );
}
