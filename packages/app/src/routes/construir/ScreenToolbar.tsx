/**
 * The bar over the board for the chosen screen (WO-1135, SDD-160, canvas `Construir-Lienzo*.dc.html`): which
 * screen of which design it is, its version, the section it illustrates, and the way into its versions and code.
 */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import type { DesignProject } from '@prdm/contracts';
import { Button } from '../../components/Button/Button.js';
import { projectBasePath } from '../../components/shell/project-nav.js';
import type { PanelKind } from './DesignPanel.js';
import styles from './DesignPanel.module.css';

export interface ScreenToolbarProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly design: DesignProject;
  readonly path: string;
  /** The revision the screen is drawn at. */
  readonly revision: number;
  readonly panel: PanelKind | null;
  readonly onPanel: (panel: PanelKind | null) => void;
}

export function ScreenToolbar({ orgSlug, projectSlug, design, path, revision, panel, onPanel }: ScreenToolbarProps): ReactElement {
  const toggle = (kind: PanelKind) => (
    <Button size="sm" variant="ghost" aria-expanded={panel === kind} onClick={() => onPanel(panel === kind ? null : kind)}>
      {kind === 'versions' ? 'Versiones' : 'Código'}
    </Button>
  );
  return (
    <div role="toolbar" aria-label="Pantalla elegida" className={styles.toolbar}>
      <b className={styles.screenName}>
        {design.title} · {path}
      </b>
      {design.docId !== null && design.sectionAnchor ? (
        <span className={styles.illustrates}>
          Ilustra: <Link to={`${projectBasePath(orgSlug, projectSlug)}/documents/${design.docId}#${design.sectionAnchor}`}>{design.sectionAnchor}</Link>
        </span>
      ) : null}
      <span className={styles.version}>v{revision}</span>
      {toggle('versions')}
      {toggle('code')}
    </div>
  );
}
