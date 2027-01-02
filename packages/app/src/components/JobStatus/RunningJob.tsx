/** A design being made: phase, screen, file, time and tokens (WO-1425). */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import type { DesignJobView } from '../../api/design';
import { cardMessages } from '../cards.messages.js';
import { formatNumber } from '../../i18n/format.js';
import { Card, Files, Warning, consumption, elapsed } from './Card';
import styles from './JobStatus.module.css';

/** From this share of the budget on, the card warns. */
const NEAR_BUDGET = 0.8;

type Progress = NonNullable<DesignJobView['progress']>;

/** The server writes its progress in Spanish (`designgen`): the known labels are said again from what they name. */
function progressText(label: string): string {
  const t = cardMessages().progress;
  const fixed: Readonly<Record<string, string>> = {
    'Pensando el próximo cambio': t.thinking,
    Revisando: t.reviewing,
    'Revisando el diseño': t.reviewingDesign,
    'Entregando la última versión completa': t.delivering,
    'Leyendo la skill': t.readingSkill,
  };
  if (Object.hasOwn(fixed, label)) return fixed[label]!;
  const match = /^(Leyendo|Escribiendo) (.+?)(?: \(cambio (\d+)\))?$/.exec(label);
  if (!match) return t.other(label);
  const [, verb, named = '', nth] = match;
  const path = named === 'el diseño' ? t.theDesign : named;
  if (verb === 'Leyendo') return t.reading(path);
  return nth ? t.writingAgain(path, nth) : t.writing(path);
}

function screenOf({ screen, screens }: Progress): string | null {
  return screen !== undefined && screens !== undefined ? cardMessages().job.screenOf(screen, screens) : null;
}

/** What is being done, from the phase; without one (an older server), from the step and its label. */
function doing(progress: Progress): ReactNode {
  const t = cardMessages();
  const { phase, file } = progress;
  if (phase === undefined) return `${t.step(progress.step, progress.total)}: ${progressText(progress.label)}.`;
  if (phase === 'planning') return t.job.planningScreens;
  if (phase === 'critique') return t.progress.reviewingDesign;
  const position = screenOf(progress);
  const verb = position === null ? t.job.alone[phase] : `${position}${t.job.colon}${t.job.doing[phase]}`;
  return file === undefined ? verb : <>{verb} <Files paths={[file]} /></>;
}

function Bar({ progress }: { readonly progress: Progress | undefined }): ReactElement {
  const t = cardMessages();
  const { phase, screen, screens } = progress ?? {};
  let bar: { label: string; now?: number; max?: number; done?: number } = { label: t.designing };
  if (phase === 'planning') bar = { label: t.job.planning };
  else if (screen !== undefined && screens !== undefined) bar = { label: t.job.screenOf(screen, screens), now: screen, max: screens, done: (screen - 1) / screens };
  else if (progress && phase === undefined) bar = { label: t.step(progress.step, progress.total), now: progress.step, max: progress.total, done: progress.step / progress.total };
  else if (progress) bar = { label: phase === 'critique' ? t.progress.reviewingDesign : t.designing };
  return (
    <div role="progressbar" aria-label={bar.label} aria-valuemin={0} aria-valuemax={bar.max} aria-valuenow={bar.now} className={styles.track}>
      {bar.done === undefined
        ? <div className={`${styles.fill} ${styles.unknown}`} />
        // The width is a measured value, which a class cannot carry.
        : <div className={styles.fill} style={{ width: `${Math.min(1, bar.done) * 100}%` }} />}
    </div>
  );
}

function Tokens({ job }: { readonly job: DesignJobView }): ReactElement | null {
  const { usage, progress } = job;
  if (!usage) return null;
  const t = cardMessages().job;
  // The budget is only set once the plan says how many screens there are.
  if (progress?.phase === 'planning') return <p className={styles.number}>{t.used(formatNumber(usage.used))}</p>;
  if (usage.budget > 0 && usage.used >= usage.budget * NEAR_BUDGET) return <Warning>{t.nearBudget(formatNumber(usage.used), formatNumber(usage.budget))}</Warning>;
  return <p className={styles.number}>{consumption(usage)}</p>;
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function RunningJob({ title, job, children }: { readonly title: string; readonly job: DesignJobView; readonly children: ReactNode }): ReactElement {
  const now = useNow();
  const t = cardMessages();
  const { progress } = job;
  return (
    <Card title={t.designingTitle(title)} time={elapsed(job.startedAt, now)}>
      <Bar progress={progress} />
      {progress ? <p className={styles.line}>{doing(progress)}</p> : null}
      {progress?.cut ? <Warning>{t.job.cut}</Warning> : null}
      <Tokens job={job} />
      {progress?.cut ? null : <p className={styles.text}>{t.keepsGoing}</p>}
      {children}
    </Card>
  );
}
