/** A design that stopped: why, what was saved and what to do (WO-1425). */
import type { ReactElement, ReactNode } from 'react';
import type { DesignJobView } from '../../api/design';
import { cardMessages } from '../cards.messages.js';
import { Card, Files, consumption, duration } from './Card';
import styles from './JobStatus.module.css';

function Saved({ job }: { readonly job: DesignJobView }): ReactElement {
  const t = cardMessages();
  const { saved } = job;
  const total = job.progress?.screens;
  if (saved === undefined) return <>{t.job.savedUnknown} {t.job.documentUnchanged}</>;
  if (saved.length === 0) return <>{t.job.savedNothing} {t.job.documentUnchanged}</>;
  return (
    <>
      {total === undefined ? t.screens(saved.length) : t.job.screensOf(saved.length, total)}{t.job.colon}
      <Files paths={saved} />. {t.job.documentUnchanged}
    </>
  );
}

export function FailedJob({ job, children }: { readonly job: DesignJobView; readonly children: ReactNode }): ReactElement {
  const t = cardMessages();
  const failures: Readonly<Record<string, { readonly reason: string; readonly todo: string }>> = t.failures;
  const code = job.errorCode ?? '';
  const failure = Object.hasOwn(failures, code) ? failures[code]! : t.genericFailure;
  return (
    <Card title={t.job.stopped} time={duration(job)} alert>
      <dl className={styles.facts}>
        <dt>{t.job.reason}</dt>
        <dd>{failure.reason}</dd>
        <dt>{t.job.saved}</dt>
        <dd>
          <Saved job={job} />
        </dd>
        <dt>{t.job.todo}</dt>
        <dd>{failure.todo}</dd>
        {job.usage ? (
          <>
            <dt>{t.job.consumption}</dt>
            <dd>{consumption(job.usage)}</dd>
          </>
        ) : null}
      </dl>
      {children}
    </Card>
  );
}
