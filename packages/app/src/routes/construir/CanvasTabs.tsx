/**
 * The canvas beside the conversation (WO-942, WO-1134, SDD-160): the living document, the board with every
 * screen of every design, the files and the design system.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { listDesignSystems, setActiveDesignSystem } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { frameKey } from '../../components/DesignBoard/board-layout.js';
import { Button, DesignSystemPicker, QuotaMeters, Skeleton, Tabs, type TabDef } from '../../components/index.js';
import styles from './CanvasTabs.module.css';
import { DesignFiles } from './DesignFiles.js';
import { DesignTab, type BoardSelection, type OpenRequest } from './DesignTab.js';
import type { UseDesigns } from './use-designs.js';
import { useLoad } from './use-load.js';

export const DOCUMENT_TAB = 'document';
export const DESIGN_TAB = 'design';

export interface CanvasTabsProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly document: ReactNode;
  readonly designs: UseDesigns;
  readonly activeTab: string;
  readonly onTab: (tab: string) => void;
  readonly selection: BoardSelection | null;
  readonly onSelection: (selection: BoardSelection | null) => void;
  /** A design to take the board to, asked for from outside the canvas. */
  readonly openRequest?: OpenRequest | null;
  /** Whether the panel takes the chat's place too; without `onExpanded` there is nothing to widen. */
  readonly expanded?: boolean;
  readonly onExpanded?: (expanded: boolean) => void;
  readonly onAsk?: () => void;
}

function Systems({ orgSlug, projectSlug }: { readonly orgSlug: string; readonly projectSlug: string }): ReactElement {
  const [changes, setChanges] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const { data, error } = useLoad(`${orgSlug}/${projectSlug}/${changes}`, () => listDesignSystems(orgSlug, projectSlug));

  function use(id: string): void {
    setFailure(null);
    setActiveDesignSystem(orgSlug, projectSlug, id).then(
      () => setChanges((n) => n + 1),
      (err: unknown) => setFailure(errorMessage(err)),
    );
  }

  const problem = failure ?? (error ? errorMessage(error) : null);
  return (
    <>
      {problem ? (
        <p role="alert" className={styles.note}>
          {problem}
        </p>
      ) : null}
      {data ? <DesignSystemPicker systems={data.systems} activeId={data.activeId} onUse={use} /> : problem ? null : <Skeleton rows={4} />}
    </>
  );
}

export function CanvasTabs({ orgSlug, projectSlug, document, designs, activeTab, onTab, selection, onSelection, openRequest = null, expanded = false, onExpanded, onAsk }: CanvasTabsProps): ReactElement {
  const [goTo, setGoTo] = useState<{ key: string; at: number } | null>(null);
  const reach = (key: string): void => setGoTo((last) => ({ key, at: (last?.at ?? 0) + 1 }));

  const tabs: TabDef[] = [
    { id: DOCUMENT_TAB, label: 'Documento', panel: document, keepMounted: true },
    {
      id: DESIGN_TAB,
      label: 'Diseño',
      // Stays mounted: coming back must not reload every screen nor lose the view.
      keepMounted: true,
      panel: (
        <DesignTab orgSlug={orgSlug} projectSlug={projectSlug} designs={designs.designs} jobs={designs.jobs} selection={selection} onSelection={onSelection} goTo={goTo} onGoTo={reach} openRequest={openRequest} onChanged={designs.reload} onAsk={onAsk} />
      ),
    },
    {
      id: 'files',
      label: 'Archivos',
      panel: (
        <DesignFiles
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          designs={designs.designs}
          onOpen={(designId, path) => {
            onTab(DESIGN_TAB);
            // Only a screen has a place on the board.
            if (!path.endsWith('.html')) return;
            onSelection({ designId, path, element: null });
            reach(frameKey(designId, path));
          }}
        />
      ),
    },
    { id: 'system', label: 'Design system', panel: <Systems orgSlug={orgSlug} projectSlug={projectSlug} /> },
  ];

  return (
    <div className={onExpanded ? `${styles.canvas} ${styles.expandable}` : styles.canvas}>
      {onExpanded ? (
        <Button variant="ghost" size="sm" className={styles.expand} onClick={() => onExpanded(!expanded)}>
          {expanded ? 'Mostrar el chat' : 'Ampliar'}
        </Button>
      ) : null}
      <Tabs
        ariaLabel="Lienzo"
        idPrefix="lienzo"
        activeId={activeTab}
        onChange={onTab}
        classNames={{ wrapper: styles.tabs, tablist: styles.tablist, tab: (selected) => (selected ? styles.tabSelected! : styles.tab!), panel: styles.panel }}
        tabs={tabs}
      />
      {designs.quota ? <QuotaMeters quota={designs.quota} /> : null}
    </div>
  );
}
