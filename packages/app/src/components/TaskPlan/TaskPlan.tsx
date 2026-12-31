import type { ReactElement } from 'react';
import type { ConstruirPlan } from '@prdm/contracts';
import styles from './TaskPlan.module.css';
import { chatMessages } from '../chat.messages.js';

export interface TaskPlanProps {
  readonly plan: ConstruirPlan;
  /** The turn was stopped: the task in progress did not finish. */
  readonly stopped: boolean;
}

type Shown = ConstruirPlan['tasks'][number]['status'] | 'stopped';

/** The agent's visible plan. Every status is written out, never only a color. */
export function TaskPlan({ plan, stopped }: TaskPlanProps): ReactElement | null {
  const { tasks } = plan;
  if (tasks.length === 0) return null;

  const done = tasks.filter((task) => task.status === 'done').length;
  const t = chatMessages();
  const summary = done === tasks.length ? t.planDone : stopped ? t.planStopped : t.step(done + 1, tasks.length);

  return (
    <section aria-label={t.plan} className={styles.plan}>
      <div className={styles.header}>
        <strong>{t.plan}</strong>
        <span className={styles.summary}>{summary}</span>
      </div>
      <ol className={styles.tasks}>
        {tasks.map((task) => {
          const shown: Shown = stopped && task.status === 'in_progress' ? 'stopped' : task.status;
          return (
            <li key={task.id} className={styles.task} data-status={shown}>
              <span className={styles.mark} aria-hidden="true" />
              <span className={styles.title}>{task.title}</span>
              <span className={styles.status}>{t.taskStatus[shown]}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
