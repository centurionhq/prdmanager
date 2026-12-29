/**
 * What the agent is doing, or did, to a design, as a card of the conversation (SDD-161 D7, canvas
 * `Construir-Lienzo-Edicion*.dc.html`, states 06 to 13). What it says may come from the model: text only.
 */
import type { ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './AgentChanges.module.css';

export interface DesignCardProps {
  readonly title: string;
  /** The line over the card: what was done and at which version. */
  readonly meta?: string;
  readonly lines: readonly string[];
  /** An indeterminate bar named by the title. */
  readonly working?: boolean;
  readonly action?: {
    readonly label: string;
    readonly icon?: string;
    readonly onClick: () => void;
    readonly disabled?: boolean;
    readonly primary?: boolean;
  };
  readonly error?: string | null;
}

export function DesignCard({ title, meta, lines, working = false, action, error = null }: DesignCardProps): ReactElement {
  return (
    <div className={styles.design}>
      {meta ? (
        <p className={styles.meta}>
          <span className={styles.mark} aria-hidden="true" />
          {meta}
        </p>
      ) : null}
      <section aria-label={title} className={styles.card}>
        <strong>{title}</strong>
        {working ? <div role="progressbar" aria-label={title} className={styles.bar} /> : null}
        {lines.map((line) => (
          <p key={line} className={styles.line}>
            {line}
          </p>
        ))}
        {action ? (
          <Button size="sm" className={styles.action} variant={action.primary ? 'primary' : 'secondary'} disabled={action.disabled} onClick={action.onClick}>
            {action.icon ? <span aria-hidden="true">{action.icon} </span> : null}
            {action.label}
          </Button>
        ) : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
      </section>
    </div>
  );
}
