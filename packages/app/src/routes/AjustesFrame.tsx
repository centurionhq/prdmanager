/** The page of every Ajustes screen: heading, the one menu and the section next to it (SDD-189). */
import type { ReactElement, ReactNode } from 'react';
import { PageHeader } from '../components/index.js';
import { SettingsNav, type SettingsNavProps } from '../components/SettingsNav/SettingsNav.js';
import styles from './AjustesLayout.module.css';
import { ajustesMessages } from './ajustes.messages.js';

export interface AjustesFrameProps extends SettingsNavProps {
  readonly subtitle?: string | undefined;
  readonly children: ReactNode;
}

export function AjustesFrame({ subtitle, orgSlug, project, children }: AjustesFrameProps): ReactElement {
  return (
    <div className={styles.page}>
      <PageHeader title={ajustesMessages().title} subtitle={subtitle} />
      <div className={styles.layout}>
        <SettingsNav orgSlug={orgSlug} project={project} />
        <section className={styles.section}>{children}</section>
      </div>
    </div>
  );
}
