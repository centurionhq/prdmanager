/**
 * The bar over the board for the chosen screen (WO-1135, SDD-160, canvas `Construir-Lienzo*.dc.html`): which
 * screen of which design it is, its version, the section it illustrates, and the way into its versions and code.
 */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import type { DesignProject } from '@prdm/contracts';
import { Button } from '../../components/Button/Button.js';
import { documentHref } from '../../lib/document-href.js';
import type { PanelKind } from './DesignPanel.js';
import styles from './DesignPanel.module.css';
import type { StepDirection } from './use-design-steps.js';
import { designMessages } from './design.messages.js';

export interface ScreenToolbarProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly design: DesignProject;
  readonly path: string;
  /** The revision the screen is drawn at. */
  readonly revision: number;
  readonly panel: PanelKind | null;
  readonly onPanel: (panel: PanelKind | null) => void;
  /** Absent for someone who only looks. */
  readonly onStep?: (direction: StepDirection) => void;
  readonly canStep: boolean;
  /** Where there is no Escape key to let go of the screen with. */
  readonly onRelease?: () => void;
}

export function ScreenToolbar({ orgSlug, projectSlug, design, path, revision, panel, onPanel, onStep, canStep, onRelease }: ScreenToolbarProps): ReactElement {
  const t = designMessages();
  const toggle = (kind: PanelKind) => (
    <Button size="sm" variant="ghost" aria-expanded={panel === kind} onClick={() => onPanel(panel === kind ? null : kind)}>
      {kind === 'versions' ? t.versions : t.code}
    </Button>
  );
  return (
    <div role="toolbar" aria-label={t.chosenScreen} className={styles.toolbar}>
      <b className={styles.screenName}>
        {design.title} · {path}
      </b>
      {design.docId !== null && design.sectionAnchor ? (
        <span className={styles.illustrates}>
          {t.illustrates} <Link to={documentHref(orgSlug, projectSlug, design.docId, `#${design.sectionAnchor}`)}>{design.sectionAnchor}</Link>
        </span>
      ) : null}
      <span className={styles.version}>v{revision}</span>
      {onStep ? (
        <>
      <Button size="sm" variant="ghost" aria-label={t.undoIn(design.title, path)} title={t.undoKeys} disabled={!canStep} onClick={() => onStep('undo')}>
        ↶
      </Button>
      <Button size="sm" variant="ghost" aria-label={t.redoIn(design.title, path)} title={t.redoKeys} disabled={!canStep} onClick={() => onStep('redo')}>
        ↷
      </Button>
        </>
      ) : null}
      {toggle('versions')}
      {toggle('code')}
      {onRelease ? (
        <Button size="sm" variant="ghost" aria-label={t.releaseScreen} onClick={onRelease}>
          ×
        </Button>
      ) : null}
    </div>
  );
}
