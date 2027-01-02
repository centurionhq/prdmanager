import type { ReactElement, ReactNode } from 'react';
import { settingsNavMessages } from '../SettingsNav/settings-nav.messages.js';
import styles from './SettingsHeader.module.css';

export interface SettingsHeaderProps {
  /** What the breadcrumb says the screen belongs to; `organization` screens are not in the Ajustes menu. */
  readonly group: 'account' | 'project' | 'organization';
  readonly title: string;
  readonly subtitle: ReactNode;
  /** The screen's primary action, on the right. */
  readonly actions?: ReactNode;
}

/** The head of every Ajustes screen (SDD-190): breadcrumb, title, one sentence, primary action and a divider. */
export function SettingsHeader({ group, title, subtitle, actions }: SettingsHeaderProps): ReactElement {
  const t = settingsNavMessages();
  return (
    <header className={styles.header}>
      <div className={styles.text}>
        <p className={styles.crumb}>
          {t.label} · {t[group]}
        </p>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.subtitle}>{subtitle}</p>
      </div>
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </header>
  );
}
