/** The page of every Ajustes screen: the one menu as a column and the screen next to it (SDD-189, SDD-190). */
import type { ReactElement, ReactNode } from 'react';
import { SettingsNav, type SettingsNavProps } from '../components/SettingsNav/SettingsNav.js';
import styles from './AjustesLayout.module.css';

export interface AjustesFrameProps extends SettingsNavProps {
  readonly children: ReactNode;
}

export function AjustesFrame({ orgSlug, project, children }: AjustesFrameProps): ReactElement {
  return (
    <div className={styles.page} data-full-bleed>
      <div className={styles.menu}>
        <SettingsNav orgSlug={orgSlug} project={project} />
      </div>
      <section className={styles.section}>{children}</section>
    </div>
  );
}
