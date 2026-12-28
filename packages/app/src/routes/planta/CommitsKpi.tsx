import { useId, useState, type ReactElement } from 'react';
import { Drawer } from '../../components/index.js';
import { formatDateTime } from '../../lib/format-date.js';
import { plural, SHORT_SHA_LENGTH } from './format.js';
import type { UntracedCommit, UntracedCommits } from './kpi-read.js';
import styles from './KpiStrip.module.css';

export type CommitKpiKind = 'with_refs' | 'traced';

const COMMIT_DRAWER_WIDTH = 640;

const COMMIT_DEFINITION: Readonly<Record<CommitKpiKind, string>> = {
  with_refs: 'Commits cuyo mensaje lleva el trailer Refs:; la lista son los que no lo llevan.',
  traced: 'Commits cuya ref resuelve la cadena hasta una feature (WO → Blueprint → Feature); la lista son los que no la resuelven.',
};

/** WO-723 (SDD-095 D7): the class is read as text in its own column, never colour alone. */
const COMMIT_CLASS_COPY: Readonly<Record<string, string>> = {
  merge: 'merge',
  bookkeeping: 'bookkeeping',
  code: 'código',
};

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

  if (commitsTotal === 0) return <span className={`num ${styles.kpiValue}`}>Sin datos</span>;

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
            <p>{COMMIT_DEFINITION[kind]}</p>
            <div className={styles.commitsCounts}>
              <p className="num">
                {kind === 'with_refs' ? `${missingRefs} de ${commitsTotal} commits sin el trailer Refs:` : `${untraced.total} de ${commitsTotal} commits sin trazar`}
              </p>
              {kind === 'traced' ? <p className="num">{plural(untraced.danglingRefs, 'ref colgante', 'refs colgantes')}</p> : null}
            </div>
            <p>Sólo las filas de clase código son trabajo; los merges y el bookkeeping no llevan Refs: por política.</p>
            {rows.length === 0 ? <p>No hay commits en esta lista.</p> : <CommitsTable rows={rows} />}
            {untraced.truncated ? <p>Se muestran los primeros {untraced.items.length} de {untraced.total}.</p> : null}
          </div>
        </Drawer>
      ) : null}
    </>
  );
}

function CommitsTable({ rows }: { readonly rows: readonly UntracedCommit[] }): ReactElement {
  return (
    <div className={styles.commitsScroll} tabIndex={0} role="group" aria-label="Commits de la lista">
      <table className={styles.commitsTable}>
        <thead>
          <tr>
            <th scope="col">Commit</th>
            <th scope="col">Clase</th>
            <th scope="col">Asunto</th>
            <th scope="col">Autor</th>
            <th scope="col">Fecha</th>
            <th scope="col">Archivos</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.sha}>
              <td>
                <span className="id">{row.sha.slice(0, SHORT_SHA_LENGTH)}</span>
                {row.gap === 'dangling_refs' ? <span className={styles.commitDangling}> ref colgante</span> : null}
              </td>
              <td>{COMMIT_CLASS_COPY[row.class] ?? row.class ?? '—'}</td>
              <td>{row.subject}</td>
              <td>{row.author}</td>
              <td>{formatDateTime(row.date)}</td>
              <td className="num">{plural(row.files.length, 'archivo', 'archivos')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
