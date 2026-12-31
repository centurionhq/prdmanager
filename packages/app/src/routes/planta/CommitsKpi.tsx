import { useId, useState, type ReactElement } from 'react';
import { Drawer } from '../../components/index.js';
import { formatDateTime } from '../../lib/format-date.js';
import { SHORT_SHA_LENGTH } from './format.js';
import type { UntracedCommit, UntracedCommits } from './kpi-read.js';
import styles from './KpiStrip.module.css';
import { kpiMessages } from './kpi.messages.js';

export type CommitKpiKind = 'with_refs' | 'traced';

const COMMIT_DRAWER_WIDTH = 640;

/** WO-723 (SDD-095 D7): the class is read as text in its own column, never colour alone. */
function commitClassCopy(commitClass: string | undefined): string {
  const { classes } = kpiMessages().commits;
  if (!commitClass) return '—';
  return Object.hasOwn(classes, commitClass) ? classes[commitClass as keyof typeof classes] : commitClass;
}

interface CommitsKpiProps {
  readonly kind: CommitKpiKind;
  readonly label: string;
  readonly ratio: string;
  readonly percent: string;
  readonly commitsTotal: number;
  readonly untraced: UntracedCommits | null;
}

export function CommitsKpi({ kind, label, ratio, percent, commitsTotal, untraced }: CommitsKpiProps): ReactElement {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const t = kpiMessages().commits;

  if (commitsTotal === 0) return <span className={`num ${styles.kpiValue}`}>{kpiMessages().noData}</span>;

  const missingRefs = untraced ? untraced.total - untraced.danglingRefs : 0;
  const hasList = untraced !== null && (kind === 'with_refs' ? missingRefs > 0 : untraced.total > 0);
  const rows = untraced === null ? [] : kind === 'with_refs' ? untraced.items.filter((item) => item.gap === 'no_refs') : untraced.items;

  return (
    <>
      {hasList ? (
        <button
          type="button"
          className={`num ${styles.kpiValue} ${styles.kpiControl}`}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${label}: ${ratio}`}
          onClick={() => setOpen(true)}
        >
          {ratio}
        </button>
      ) : (
        <span className={`num ${styles.kpiValue}`}>{ratio}</span>
      )}
      <span className={styles.kpiPercent}>{percent}</span>
      {hasList ? (
        <Drawer open={open} title={label} onClose={() => setOpen(false)} width={COMMIT_DRAWER_WIDTH}>
          <div id={panelId} className={styles.commitsBody}>
            <p>{t.definition[kind]}</p>
            <div className={styles.commitsCounts}>
              <p className="num">
                {kind === 'with_refs' ? t.missingRefs(missingRefs, commitsTotal) : t.untraced(untraced.total, commitsTotal)}
              </p>
              {kind === 'traced' ? <p className="num">{t.dangling(untraced.danglingRefs)}</p> : null}
            </div>
            <p>{t.policy}</p>
            {rows.length === 0 ? <p>{t.empty}</p> : <CommitsTable rows={rows} />}
            {untraced.truncated ? <p>{t.truncated(untraced.items.length, untraced.total)}</p> : null}
          </div>
        </Drawer>
      ) : null}
    </>
  );
}

function CommitsTable({ rows }: { readonly rows: readonly UntracedCommit[] }): ReactElement {
  const t = kpiMessages().commits;
  return (
    <div className={styles.commitsScroll} tabIndex={0} role="group" aria-label={t.list}>
      <table className={styles.commitsTable}>
        <thead>
          <tr>
            <th scope="col">{t.headers.commit}</th>
            <th scope="col">{t.headers.kind}</th>
            <th scope="col">{t.headers.subject}</th>
            <th scope="col">{t.headers.author}</th>
            <th scope="col">{t.headers.date}</th>
            <th scope="col">{t.headers.files}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.sha}>
              <td>
                <span className="id">{row.sha.slice(0, SHORT_SHA_LENGTH)}</span>
                {row.gap === 'dangling_refs' ? <span className={styles.commitDangling}> {t.danglingTag}</span> : null}
              </td>
              <td>{commitClassCopy(row.class)}</td>
              <td>{row.subject}</td>
              <td>{row.author}</td>
              <td>{formatDateTime(row.date)}</td>
              <td className="num">{t.files(row.files.length)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
