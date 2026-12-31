/**
 * The canvas beside the conversation (WO-942, WO-1134, SDD-160): the living document, the board with every
 * screen of every design, the files and the design system.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { frameKey } from '../../components/DesignBoard/board-layout.js';
import { Button, QuotaMeters, Tabs, type TabDef } from '../../components/index.js';
import styles from './CanvasTabs.module.css';
import { useMediaQuery } from '../../lib/use-media-query.js';
import { DesignFiles } from './DesignFiles.js';
import type { Mark } from './annotations.js';
import type { VersionRequest } from './turn-reducer.js';
import type { Comparison } from './use-compare.js';
import type { ViewedRevision } from './use-board-frames.js';
import type { HandMove } from './element/use-element-toolbar.js';
import { DesignTab, type BoardSelection, type OpenRequest, type DesignTabProps } from './DesignTab.js';
import type { DesignWork } from './design-work.js';
import type { LayersRequest } from './turn-reducer.js';
import { SystemPane } from './system/SystemPane.js';
import type { SystemStudio } from './system/use-system-studio.js';
import { Connectors } from './live/Connectors.js';
import { MediaDisabled } from './media/MediaDisabled.js';
import type { UseDesigns } from './use-designs.js';
import { construirMessages } from './construir.messages.js';

export const DOCUMENT_TAB = 'document';
export const DESIGN_TAB = 'design';
export const SYSTEM_TAB = 'system';
export const DATA_TAB = 'data';
export const CATALOG_TAB = 'catalog';

export interface CanvasTabsProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly document: ReactNode;
  readonly designs: UseDesigns;
  /** The design system being looked at; its confirmations are in the conversation. */
  readonly studio: SystemStudio;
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
  readonly viewing: ViewedRevision | null;
  readonly onViewing: (viewing: ViewedRevision | null) => void;
  readonly comparing: Comparison | null;
  readonly onComparing: (comparing: Comparison | null) => void;
  readonly version?: VersionRequest | null;
  readonly approval?: DesignTabProps['approval'];
  readonly marks?: readonly Mark[];
  readonly onMarks?: (marks: readonly Mark[]) => void;
  /** Grows with each lock taken off from the chat. */
  readonly unlocks?: number;
  /** What the turn is doing, or just did, to a design. */
  readonly work?: DesignWork | null;
  /** What goes under the board for the design in front (SDD-155). */
  readonly exporting?: ReactNode;
  /** The files attached to the conversation. */
  readonly attached?: ReactNode;
  /** `byPerson`: the thread names who did it. */
  readonly onHand?: (text: string, byPerson?: boolean) => void;
  readonly onMoved?: (move: HandMove) => void;
  readonly present?: { readonly designId: string; readonly at: number } | null;
  readonly layers?: LayersRequest | null;
  /** The catalog tab: what the project keeps for the agent. */
  readonly catalog?: ReactNode;
  /** For someone who only looks: the document and its designs, with nothing to change them with. */
  readonly readOnly?: boolean;
  /** Said under the board about the design in front. */
  readonly note?: string | null;
}

export function CanvasTabs({ orgSlug, projectSlug, document, designs, studio, activeTab, onTab, selection, onSelection, openRequest = null, expanded = false, onExpanded, onAsk, work = null, onHand, onMoved, layers = null, present = null, exporting = null, attached = null, unlocks = 0, marks, onMarks, viewing, onViewing, comparing, onComparing, version, approval, catalog = null, readOnly = false, note = null }: CanvasTabsProps): ReactElement {
  const [goTo, setGoTo] = useState<{ key: string; at: number } | null>(null);
  const narrow = useMediaQuery('(max-width: 767px)');
  const t = construirMessages();
  const reach = (key: string): void => setGoTo((last) => ({ key, at: (last?.at ?? 0) + 1 }));

  const tabs: TabDef[] = [
    { id: DOCUMENT_TAB, label: t.document, panel: document, keepMounted: true },
    {
      id: DESIGN_TAB,
      label: t.tabDesign,
      // Stays mounted: coming back must not reload every screen nor lose the view.
      keepMounted: true,
      panel: (
        <DesignTab orgSlug={orgSlug} projectSlug={projectSlug} designs={designs.designs} jobs={designs.jobs} selection={selection} onSelection={onSelection} goTo={goTo} onGoTo={reach} openRequest={openRequest} onChanged={designs.reload} onAsk={onAsk} work={work} onHand={onHand} onMoved={onMoved} layers={layers} present={present} unlocks={unlocks} marks={marks} onMarks={onMarks} viewing={viewing} onViewing={onViewing} comparing={comparing} onComparing={onComparing} version={version} approval={approval} readOnly={readOnly} />
      ),
    },
    ...(readOnly ? [] : [
    {
      id: 'files',
      label: t.tabFiles,
      panel: (
        <>
        {attached}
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
        <MediaDisabled orgSlug={orgSlug} projectSlug={projectSlug} />
        </>
      ),
    },
    { id: DATA_TAB, label: t.tabData, panel: <Connectors orgSlug={orgSlug} projectSlug={projectSlug} /> },
    { id: SYSTEM_TAB, label: narrow ? t.tabSystemNarrow : t.tabSystem, panel: <SystemPane studio={studio} /> },
    ...(catalog ? [{ id: CATALOG_TAB, label: t.tabCatalog, panel: catalog }] : []),
    ]),
  ];

  return (
    <div className={onExpanded ? `${styles.canvas} ${styles.expandable}` : styles.canvas}>
      {onExpanded ? (
        <Button variant="ghost" size="sm" className={styles.expand} onClick={() => onExpanded(!expanded)}>
          {expanded ? t.showChat : t.widen}
        </Button>
      ) : null}
      <Tabs
        ariaLabel={t.canvas}
        idPrefix="lienzo"
        activeId={activeTab}
        onChange={onTab}
        classNames={{ wrapper: styles.tabs, tablist: styles.tablist, tab: (selected) => (selected ? styles.tabSelected! : styles.tab!), panel: styles.panel }}
        tabs={tabs}
      />
      {activeTab === DESIGN_TAB && note !== null ? (
        <p role="status" className={styles.note}>
          {note}
        </p>
      ) : null}
      {activeTab === DESIGN_TAB ? exporting : null}
      {designs.quota ? <QuotaMeters quota={designs.quota} /> : null}
    </div>
  );
}
