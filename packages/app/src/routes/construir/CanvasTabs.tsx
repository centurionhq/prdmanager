/**
 * The canvas beside the conversation (WO-942, SDD-141, canvas `Construir-Diseno*.dc.html`): the living document,
 * one tab per design, the files and the design system.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { listDesignSystems, setActiveDesignSystem } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { DesignSystemPicker, QuotaMeters, Skeleton, Tabs, type SelectedElement, type TabDef } from '../../components/index.js';
import styles from './CanvasTabs.module.css';
import { DesignFiles } from './DesignFiles.js';
import { DesignView } from './DesignView.js';
import type { UseDesigns } from './use-designs.js';
import { useLoad } from './use-load.js';

export const DOCUMENT_TAB = 'document';
export const designTab = (designId: string): string => `design:${designId}`;

export interface CanvasTabsProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly document: ReactNode;
  readonly designs: UseDesigns;
  readonly activeTab: string;
  readonly onTab: (tab: string) => void;
  readonly onSelectElement: (element: SelectedElement) => void;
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

export function CanvasTabs({ orgSlug, projectSlug, document, designs, activeTab, onTab, onSelectElement }: CanvasTabsProps): ReactElement {
  const [screens, setScreens] = useState<Readonly<Record<string, string>>>({});
  const chooseScreen = (designId: string, path: string): void => setScreens((all) => ({ ...all, [designId]: path }));

  const tabs: TabDef[] = [
    { id: DOCUMENT_TAB, label: 'Documento', panel: document, keepMounted: true },
    ...designs.designs.map((design) => ({
      id: designTab(design.id),
      label: design.title,
      panel: (
        <DesignView
          key={design.id}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          design={design}
          screen={screens[design.id] ?? null}
          onScreen={(path) => chooseScreen(design.id, path)}
          onSelectElement={onSelectElement}
          onChanged={designs.reload}
        />
      ),
    })),
    {
      id: 'files',
      label: 'Archivos',
      panel: (
        <DesignFiles
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          designs={designs.designs}
          onOpen={(designId, path) => {
            chooseScreen(designId, path);
            onTab(designTab(designId));
          }}
        />
      ),
    },
    { id: 'system', label: 'Design system', panel: <Systems orgSlug={orgSlug} projectSlug={projectSlug} /> },
  ];

  return (
    <div className={styles.canvas}>
      <Tabs
        ariaLabel="Lienzo"
        idPrefix="lienzo"
        activeId={tabs.some((item) => item.id === activeTab) ? activeTab : DOCUMENT_TAB}
        onChange={onTab}
        classNames={{ wrapper: styles.tabs, tablist: styles.tablist, tab: (selected) => (selected ? styles.tabSelected! : styles.tab!), panel: styles.panel }}
        tabs={tabs}
      />
      {designs.quota ? <QuotaMeters quota={designs.quota} /> : null}
    </div>
  );
}
