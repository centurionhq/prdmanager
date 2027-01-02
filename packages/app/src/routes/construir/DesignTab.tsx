/**
 * The «Diseño» tab (WO-1134, SDD-160): every screen of every design of the conversation on one board, with the
 * ones still being generated in their place. Which screen is chosen, and which element of it, belongs to the
 * page: it is what the next message is about.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { isDesignJobFinished, type DesignApprovalCompare, type DesignProject } from '@prdm/contracts';
import type { DesignJobView } from '../../api/design.js';
import { AnnotationLayer } from '../../components/AnnotationLayer/AnnotationLayer.js';
import { DataStatus } from './live/DataStatus.js';
import { Button, DesignBoard, ToggleChips, type SelectedElement } from '../../components/index.js';
import { Inspector } from '../../components/Inspector/Inspector.js';
import { frameKey } from '../../components/DesignBoard/board-layout.js';
import { DESIGN_BRIDGE_RECTS_MAX, type DesignBridgeCommand } from '@prdm/contracts';
import type { ElementLayer } from '../../components/DesignBoard/DesignBoard.js';
import type { Box } from '../../components/ElementToolbar/place-toolbar.js';
import type { BoardScreen } from '../../components/DesignBoard/DesignBoard.js';
import { useMediaQuery } from '../../lib/use-media-query.js';
import styles from './CanvasTabs.module.css';
import { useElementToolbar, type ElementMark, type HandMove } from './element/use-element-toolbar.js';
import { Annotate } from './Annotate.js';
import { DeckEdit, useSlideEdit } from './deck/DeckEdit.js';
import { DeckSide } from './deck/DeckSide.js';
import { fileKeyOf, slidePath, splitScreen } from './deck/deck-source.js';
import { DeckView } from './deck/DeckView.js';
import { slideScreens, useDecks } from './deck/use-decks.js';
import { drawn, noted, numbered, onScreen, NOTE_MAX, type Mark, type MarkTool } from './annotations.js';
import { useCompare, type Comparison } from './use-compare.js';
import { listDesignRevisions } from '../../api/design-revisions.js';
import { DesignComments } from './DesignComments.js';
import { DesignPanel, type PanelKind } from './DesignPanel.js';
import { useDesignComments, type NumberedComment } from './use-design-comments.js';
import { getDesignFile } from '../../api/design.js';
import { LayerTree } from '../../components/LayerTree/LayerTree.js';
import { layersOf, type Layer } from './element/design-layers.js';
import type { LayersRequest, VersionRequest } from './turn-reducer.js';
import { useLoad } from './use-load.js';
import { useChangedElements, type StyleChange } from './element/use-changed-elements.js';
import { Tweaks } from './Tweaks.js';
import type { DesignWork } from './design-work.js';
import panelStyles from './DesignPanel.module.css';
import { ScreenToolbar } from './ScreenToolbar.js';
import { ChangeList } from './delivery/ChangeList.js';
import deliveryStyles from './delivery/delivery.module.css';
import { approvedCaption, designStatus } from './delivery/design-status.js';
import { useApprovalCompare } from './delivery/use-approval-compare.js';
import { useBoardFrames, type ViewedRevision } from './use-board-frames.js';
import { useDesignSteps, type StepDirection } from './use-design-steps.js';
import { designMessages } from './design.messages.js';
import { selectedElement } from '../../components/DesignPreview/preview-protocol.js';

export interface BoardSelection {
  readonly designId: string;
  readonly path: string;
  readonly element: SelectedElement | null;
  /** The slide of a deck that is chosen (SDD-154 F5-21). */
  readonly slide?: { readonly id: string; readonly number: number };
  /** The person clicked this screen or element, so the next message is about it (SDD-192). Opening,
   * navigating or viewing a version chooses without it; sending consumes it. */
  readonly picked?: boolean;
}

/** What a click and a drag on the board do (canvas `Construir-Lienzo*.dc.html`). */
export type BoardMode = 'select' | 'edit' | 'comment' | 'annotate';

const modes = (): readonly { readonly value: BoardMode; readonly label: string }[] => {
  const t = designMessages();
  return [
    { value: 'select', label: t.select },
    { value: 'edit', label: t.edit },
    { value: 'comment', label: t.comment },
    { value: 'annotate', label: t.annotate },
  ];
};

/** `at` tells one request from the next. */
export interface OpenRequest {
  readonly designId: string;
  /** A panel to open beside it. */
  readonly panel?: PanelKind;
  readonly at: number;
}

export interface DesignTabProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designs: readonly DesignProject[];
  readonly jobs: readonly DesignJobView[];
  readonly selection: BoardSelection | null;
  readonly onSelection: (selection: BoardSelection | null) => void;
  /** Takes the board to a screen chosen elsewhere; `at` tells one request from the next. */
  /** The deck the chat asked to present. */
  readonly present?: { readonly designId: string; readonly at: number } | null;
  readonly goTo: { readonly key: string; readonly at: number } | null;
  readonly onGoTo: (key: string) => void;
  readonly openRequest: OpenRequest | null;
  /** A design was written from here, or turned out to have moved on. */
  readonly onChanged: () => void;
  /** Takes the person to the chat, to ask about what is picked. */
  readonly onAsk?: () => void;
  readonly work?: DesignWork | null;
  /** Says in the chat what the person changed here by hand. */
  /** `byPerson`: the thread names who did it. */
  readonly onHand?: (text: string, byPerson?: boolean) => void;
  readonly onMoved?: (move: HandMove) => void;
  /** The earlier version being looked at, and the one beside the current one: the chat speaks of them too. */
  readonly viewing: ViewedRevision | null;
  readonly onViewing: (viewing: ViewedRevision | null) => void;
  readonly comparing: Comparison | null;
  readonly onComparing: (comparing: Comparison | null) => void;
  /** The version the agent asked to show. */
  readonly version?: VersionRequest | null;
  /** The comparison with the approved version the agent asked for. */
  readonly approval?: { readonly comparison: DesignApprovalCompare; readonly at: number } | null;
  /** What has been marked on the screens and not sent yet. */
  readonly marks?: readonly Mark[];
  readonly onMarks?: (marks: readonly Mark[]) => void;
  /** Grows with each lock taken off from the chat. */
  readonly unlocks?: number;
  /** The layers the agent asked to see. */
  readonly layers?: LayersRequest | null;
  /** The screens are only looked at: nothing on the board changes a design. */
  readonly readOnly?: boolean;
}

/** A path has no `:`, so the first one ends the design's id. */
function partsOf(key: string): { designId: string; path: string; slide?: string } {
  const colon = key.indexOf(':');
  return { designId: key.slice(0, colon), ...splitScreen(key.slice(colon + 1)) };
}

/** Said over the element itself (SDD-161, states 06, 07 and 11 of the drawing). */
function elementMark({ status, revision }: DesignWork): ElementMark | undefined {
  const t = designMessages();
  if (status === 'working') return { tone: 'working', text: t.agentWorking };
  if (status === 'done') return revision === null ? undefined : { tone: 'done', text: t.agentDone(revision), revision };
  return status === 'failed' ? { tone: 'unchanged', text: t.agentUnchanged } : undefined;
}

/** Each screen with the elements a change of a shared style reached. */
function outlined(screens: readonly BoardScreen[], changed: Readonly<Record<string, readonly string[]>>): readonly BoardScreen[] {
  return screens.map((screen) => (changed[screen.path]?.length ? { ...screen, changed: changed[screen.path], mark: 'done' as const } : screen));
}

/** The screens a change is about say so by their name; the one with the element mark already does. */
function marked(screens: readonly BoardScreen[], { screens: paths, status, revision }: DesignWork, skip: string | null): readonly BoardScreen[] {
  const mark = status === 'working' ? 'working' : status === 'done' && revision !== null ? 'done' : undefined;
  return mark ? screens.map((screen) => (paths.includes(screen.path) && screen.path !== skip ? { ...screen, mark } : screen)) : screens;
}

export function DesignTab({ orgSlug, projectSlug, designs, jobs, selection, onSelection, goTo, onGoTo, openRequest, onChanged, onAsk = () => {}, work = null, onHand, onMoved, layers = null, present = null, unlocks = 0, marks = [], onMarks = () => {}, viewing, onViewing: setViewing, comparing, onComparing, version = null, approval = null, readOnly = false }: DesignTabProps): ReactElement {
  /** The comparison with the approved version on screen; leaving it is the person's. */
  const [against, setAgainst] = useState<DesignApprovalCompare | null>(null);
  const [live, setLive] = useState<readonly string[]>([]);
  const isMobile = useMediaQuery('(max-width: 767px)');
  const t = designMessages();
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [mode, setMode] = useState<BoardMode>('select');
  /** The column of the mode itself: the comments, or the marks. */
  const [modePanel, setModePanel] = useState(false);
  /** The inspector and the panel of versions or code share the column beside the canvas. */
  const [inspecting, setInspecting] = useState(false);
  const inspect = (open: boolean): void => {
    setInspecting(open);
    if (open) {
      setPanel(null);
      setModePanel(false);
    }
  };
  const openPanel = (next: PanelKind | null): void => {
    setPanel(next);
    if (next !== null) {
      setInspecting(false);
      setModePanel(false);
    }
  };
  /** Pressing the mode already in use closes its column, or brings it back. */
  function changeMode(next: BoardMode | null): void {
    onComparing(null);
    setAgainst(null);
    if (next !== null) setMode(next);
    const chosenMode = next ?? mode;
    // A slide's own buttons take the place of the design's adjustments; pressing «Editar» again brings those.
    const slideButtons = next === 'edit' && (chosen ? chosenSlide !== undefined : deckId !== undefined);
    // On a phone the sheet would cover what is about to be marked.
    const open = next !== null ? !(isMobile && next === 'annotate') : !modePanel;
    if (chosenMode === 'comment' || chosenMode === 'annotate') {
      setModePanel(open);
      if (open) {
        setPanel(null);
        setInspecting(false);
      }
    } else {
      setModePanel(false);
      if (slideButtons) setPanel(null);
      if (chosenMode === 'edit') inspect(!slideButtons);
    }
  }
  /** The panel stays on the last screen chosen when the board is let go of. */
  const last = useRef(selection);
  if (selection) last.current = selection;
  // Oldest first: a design that changes must not move the others, which would reload their frames.
  const ordered = [...designs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const frames = useBoardFrames(orgSlug, projectSlug, ordered, live, viewing);
  const { decks, failed: decksFailed } = useDecks(orgSlug, projectSlug, ordered);
  const boardDesigns = slideScreens(frames.designs, ordered, decks, decksFailed, viewing?.designId);
  const designOf = (id: string | undefined): DesignProject | undefined => designs.find((design) => design.id === id);
  const statusOf = (id: string) => {
    const found = designs.find((design) => design.id === id);
    return found && designStatus(found);
  };

  /** The slide a screen of a deck is about: the one named, or the first. */
  const slideOf = (designId: string, path: string, slideId?: string) => {
    if (path !== 'index.html' || viewing?.designId === designId) return undefined;
    const slides = decks[designId];
    return slides?.find((slide) => slide.id === slideId) ?? slides?.[0];
  };
  const keyOf = (designId: string, path: string, slideId?: string): string => {
    const slide = slideOf(designId, path, slideId);
    return frameKey(designId, slide ? slidePath(path, slide.id) : path);
  };
  const selectionAt = (designId: string, path: string, slideId?: string, element: SelectedElement | null = null, picked = false): BoardSelection => {
    const slide = slideOf(designId, path, slideId);
    return { designId, path, element, ...(slide ? { slide: { id: slide.id, number: slide.number } } : {}), ...(picked && { picked }) };
  };
  const chosenSlide = selection ? slideOf(selection.designId, selection.path, selection.slide?.id) : undefined;
  const active = selection ? keyOf(selection.designId, selection.path, selection.slide?.id) : null;
  // A deck chosen by its file, or whose slides moved, ends up with a slide and its current number.
  useEffect(() => {
    if (!selection || !chosenSlide || (selection.slide?.id === chosenSlide.id && selection.slide.number === chosenSlide.number)) return;
    onSelection(selectionAt(selection.designId, selection.path, chosenSlide.id, selection.element, selection.picked));
  }, [selection, chosenSlide?.id, chosenSlide?.number]);

  const wantedKey = goTo ? (({ designId, path, slide }) => keyOf(designId, path, slide))(partsOf(goTo.key)) : null;
  // A new object only when the place asked for changes: the board moves at each one.
  const boardGoTo = useMemo(() => (goTo ? { key: wantedKey!, at: goTo.at } : null), [goTo?.at, wantedKey]);
  const onLive = useCallback((keys: readonly string[]) => {
    const files = [...new Set(keys.map(fileKeyOf))];
    setLive((now) => (now.length === files.length && files.every((key, at) => key === now[at]) ? now : files));
  }, []);

  /** The deck being presented. */
  const [presenting, setPresenting] = useState<string | null>(null);
  const deckIds = ordered.filter((design) => (decks[design.id]?.length ?? 0) > 0).map((design) => design.id);
  const deckId = selection && deckIds.includes(selection.designId) ? selection.designId : deckIds[0];
  const presentAsked = useRef(0);
  useEffect(() => {
    if (!present || present.at === presentAsked.current || !deckIds.includes(present.designId)) return;
    presentAsked.current = present.at;
    setViewing(null);
    onComparing(null);
    setPresenting(present.designId);
  }, [present?.at, deckIds.join()]);
  const presented = presenting !== null && deckIds.includes(presenting) ? designOf(presenting) : undefined;
  const presentButton = deckId ? (
    <Button size="sm" onClick={() => setPresenting(deckId)}>
      {t.present}
    </Button>
  ) : null;
  const chosen = designOf(selection?.designId);
  /** The design whose live data is said under the board: the one in hand, or the first. */
  const front = chosen ?? ordered[0];
  const slideEdit = useSlideEdit(orgSlug, projectSlug, {
    onDone: ({ designId, revision, kind, slide }) => {
      steps.note(designId, revision);
      const done = kind === 'move' ? t.slideMoved(slide.title, slide.number) : kind === 'delete' ? t.slideDeleted(slide.title) : t.slideDuplicated;
      onHand?.(t.handSlides(done, revision), true);
      // The one that goes leaves its neighbour chosen.
      if (kind === 'delete') {
        const slides = decks[designId] ?? [];
        const at = slides.findIndex((candidate) => candidate.id === slide.id);
        const neighbour = slides[at + 1] ?? slides[at - 1];
        if (neighbour) onSelection(selectionAt(designId, 'index.html', neighbour.id));
      }
      onChanged();
    },
    // It may have moved on: it is read again.
    onFailed: onChanged,
  });
  const panelled = designOf(last.current?.designId);
  const viewed = designOf(viewing?.designId);
  const steps = useDesignSteps(orgSlug, projectSlug, onChanged);
  const opened = useRef(0);

  // Its screens may still be on their way: the request waits for them.
  useEffect(() => {
    if (!openRequest || openRequest.at === opened.current) return;
    const screens = frames.designs.find((design) => design.id === openRequest.designId)?.screens;
    const screen = screens?.find((candidate) => candidate.path === 'index.html') ?? screens?.[0];
    if (!screen) return;
    opened.current = openRequest.at;
    setViewing(null);
    if (openRequest.panel) openPanel(openRequest.panel);
    onSelection(selectionAt(openRequest.designId, screen.path));
    onGoTo(frameKey(openRequest.designId, screen.path));
  }, [openRequest, frames.designs]);
  const canStep = chosen !== undefined && viewing?.designId !== chosen.id;
  const step = (direction: StepDirection): void => {
    if (canStep) steps.step(chosen, direction);
  };

  /** The shared style changed from the panel, until the design moves past it. */
  const [tweaked, setTweaked] = useState<StyleChange | null>(null);
  const current = (change: StyleChange | null): StyleChange | null => (change && (designOf(change.designId)?.revision ?? 0) <= change.revision ? change : null);

  const comments = useDesignComments(orgSlug, projectSlug, ordered, jobs, mode === 'comment');

  // The floating bar of the picked element; an earlier version is only looked at.
  const elementId = selection?.element?.elementId;
  // What the turn did stops being news once the design moves past it.
  const workedOn = designOf(work?.designId);
  const news = work && workedOn && !(work.revision !== null && workedOn.revision > work.revision) ? work : null;
  const byAgent = news && news.elementId === null && news.status === 'done' && news.revision !== null ? { designId: news.designId, revision: news.revision, screens: news.screens, variables: news.variables ?? [] } : null;
  const styled = current(tweaked) ?? current(byAgent);
  const changed = useChangedElements(orgSlug, projectSlug, styled);
  const onElement = news !== null && news.elementId !== null && news.elementId === elementId && news.designId === selection?.designId && news.screens.includes(selection.path);
  const bar = useElementToolbar({
    orgSlug,
    projectSlug,
    target: !readOnly && chosen && elementId !== undefined && viewing?.designId !== chosen.id ? { design: chosen, path: selection!.path, elementId } : null,
    compact: isMobile,
    onChanged,
    onWritten: steps.note,
    onReselect: (id) => onSelection({ ...selection!, element: { elementId: id, label: selectedElement({ type: 'select', elementId: id, tag: 'ul', text: '', session: '' }).label } }),
    onAsk: () => {
      onSelection({ ...selection!, picked: true });
      onAsk();
    },
    onGone: () => onSelection({ ...selection!, element: null, picked: false }),
    mark: onElement ? elementMark(news) : undefined,
    inspecting: inspecting && panel === null,
    onInspect: inspect,
    onHand: (what, revision) => onHand?.(t.handElement(what, revision), true),
    onMoved,
    onUndo: () => step('undo'),
    onCommented: comments.reload,
    unlocks,
  });

  // In «Editar», what is picked is there to be changed: its properties open with it.
  useEffect(() => {
    if (mode === 'edit' && elementId !== undefined) inspect(true);
  }, [elementId, mode]);

  const [tool, setTool] = useState<MarkTool>('rect');
  const bridgeless = useRef<((command: DesignBridgeCommand) => void) | null>(null);
  /** «Anotar» takes the place of the element's bar on the chosen screen: it asks where everything is. */
  const marking = mode === 'annotate' && chosen !== undefined && viewing?.designId !== chosen.id;
  const sourceKey = marking ? `${chosen.id}:${chosen.revision}:${selection!.path}` : null;
  const markedSource = useLoad(sourceKey, async () => layersOf((await getDesignFile(orgSlug, projectSlug, chosen!.id, selection!.path)).content));
  const markable: readonly Layer[] = sourceKey !== null && markedSource.dataKey === sourceKey ? (markedSource.data ?? []) : [];
  const annotation: ElementLayer | undefined = marking
    ? {
        measure: markable.slice(0, DESIGN_BRIDGE_RECTS_MAX).map((layer) => layer.id),
        locked: [],
        link: bridgeless,
        onMessage: () => {},
        render: (view) => {
          const inScreen = ([elementId, box]: [string, Box]) => ({ elementId, x: (box.x - view.frame.x) / view.scale, y: (box.y - view.frame.y) / view.scale, width: box.width / view.scale, height: box.height / view.scale });
          const size = { width: view.frame.width / view.scale, height: view.frame.height / view.scale };
          const target = { designId: chosen.id, title: chosen.title, path: selection!.path, ...(chosenSlide ? { slide: { id: chosenSlide.id, number: chosenSlide.number } } : {}), layers: markable, rects: [...view.rects].map(inScreen), size };
          return (
            <AnnotationLayer
              key={active}
              label={chosenSlide ? t.marksOnSlide(chosenSlide.number) : t.marksOn(target.path)}
              frame={view.frame}
              scale={view.scale}
              tool={tool}
              shapes={numbered(marks).filter((mark) => onScreen(mark, target))}
              noteMax={NOTE_MAX}
              onWheel={view.wheel}
              onDraw={(from, to) => {
                const mark = tool === 'text' ? null : drawn(marks, target, tool, from, to);
                if (mark) onMarks([...marks, mark]);
              }}
              onNote={(at, text) => onMarks(noted(marks, target, at, text))}
            />
          );
        },
      }
    : undefined;

  /** The slide an element is on; what hangs from none is the first one's. */
  const slideHolding = (designId: string, id: string | undefined) => decks[designId]?.find((slide) => id !== undefined && slide.elementIds.has(id)) ?? decks[designId]?.[0];

  /** Open comments, each on the screen it is about. */
  function pinned(designId: string, screens: readonly BoardScreen[]): readonly BoardScreen[] {
    if (mode !== 'comment' || viewing?.designId === designId) return screens;
    return screens.map((screen) => ({
      ...screen,
      pins: (comments.comments ?? [])
        .filter((comment) => comment.designId === designId && comment.path === screen.path && comment.status === 'open' && comment.anchorState !== 'lost')
        .filter((comment) => !screen.slide || slideHolding(designId, comment.anchor.elementId)?.id === screen.slide.id)
        .map(({ number, anchor }) => ({ number, ...anchor })),
    }));
  }

  function goToComment({ designId, path, anchor }: NumberedComment): void {
    const slide = slideHolding(designId, anchor.elementId)?.id;
    onSelection(selectionAt(designId, path, slide));
    onGoTo(keyOf(designId, path, slide));
    // On a phone the sheet covers what was just asked to be seen.
    if (isMobile) setModePanel(false);
  }

  const compared = useCompare(orgSlug, projectSlug, designOf(comparing?.designId), comparing);

  const approved = useApprovalCompare(orgSlug, projectSlug, designOf(against?.designId), against);
  const comparedApproval = designOf(against?.designId);

  const shownApproval = useRef(0);
  useEffect(() => {
    if (!approval || approval.at === shownApproval.current || !designOf(approval.comparison.designId)) return;
    shownApproval.current = approval.at;
    setViewing(null);
    onComparing(null);
    if (isMobile) setPanel(null);
    setAgainst(approval.comparison);
  }, [approval?.at, designs]);

  function compare(comparison: Comparison): void {
    setAgainst(null);
    setViewing(null);
    onComparing(comparison);
    // On a phone the sheet of versions covers the two frames.
    if (isMobile) setPanel(null);
  }

  const shownVersion = useRef(0);
  useEffect(() => {
    if (!version || version.at === shownVersion.current) return;
    if (!frames.designs.find((design) => design.id === version.designId)?.screens.length) return;
    shownVersion.current = version.at;
    const { designId, path, revision } = version;
    if (version.compare) return compare({ designId, path, revision });
    void listDesignRevisions(orgSlug, projectSlug, designId).then(
      (revisions) => {
        const found = revisions.find((candidate) => candidate.number === revision);
        if (!found) return;
        onComparing(null);
        setAgainst(null);
        setViewing({ designId, revision, files: found.files, ...(version.approved && { approved: true as const }) });
        onSelection({ designId, path, element: null });
        onGoTo(frameKey(designId, path));
      },
      // The versions stay in their panel, to be picked by hand.
      () => openPanel('versions'),
    );
  }, [version?.at, frames.designs]);

  /** The design whose layers are open (WO-954). */
  const [layered, setLayered] = useState<string | null>(null);
  const layersOpen = chosen !== undefined && layered === chosen.id && viewing?.designId !== chosen.id;
  const source = useLoad(layersOpen ? `${chosen.id}:${chosen.revision}:${selection!.path}` : null, async () => layersOf((await getDesignFile(orgSlug, projectSlug, chosen!.id, selection!.path)).content));
  // What is shown is kept while the same screen is read again.
  const rows: readonly Layer[] = layersOpen && source.dataKey?.startsWith(`${chosen.id}:`) && source.dataKey.endsWith(`:${selection!.path}`) ? (source.data ?? []) : [];
  const pickLayer = (path: string, designId: string, row: Layer | undefined, picked = false): void =>
    onSelection(selectionAt(designId, path, slideHolding(designId, row?.id)?.id, row ? { elementId: row.id, label: row.label } : null, picked));

  const asked = useRef(0);
  useEffect(() => {
    if (!layers || layers.at === asked.current) return;
    if (!frames.designs.find((design) => design.id === layers.designId)?.screens.some((screen) => screen.path === layers.path)) return;
    asked.current = layers.at;
    const { designId, path, elementId } = layers;
    setViewing(null);
    setLayered(designId);
    pickLayer(path, designId, undefined);
    onGoTo(frameKey(designId, path));
    if (elementId === null) return;
    void getDesignFile(orgSlug, projectSlug, designId, path).then(
      (file) => pickLayer(path, designId, layersOf(file.content).find((row) => row.id === elementId)),
      // The screen is open with its layers: the element is then picked by hand.
      () => {},
    );
  }, [layers?.at, frames.designs]);

  /** The slides are changed by hand in «Editar», over the current version. */
  const editable = mode === 'edit' && chosen !== undefined && chosenSlide !== undefined && !bar.saving;
  const slideButtons = editable ? <DeckEdit slide={chosenSlide} total={decks[chosen.id]!.length} busy={slideEdit.busy} onRun={(operation) => slideEdit.run(chosen, operation)} /> : null;

  /** Alt with an arrow moves the chosen slide: the keyboard's way of dragging it. */
  function moveByKey(event: KeyboardEvent): boolean {
    const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!editable || !event.altKey || event.ctrlKey || event.metaKey || by === 0) return false;
    event.preventDefault();
    const to = chosenSlide.number + by;
    if (to >= 1 && to <= decks[chosen.id]!.length) slideEdit.run(chosen, { kind: 'move', slideId: chosenSlide.id, to });
    return true;
  }

  /** Ctrl or Cmd with Z or Y, on the board only and for the chosen design only. */
  function shortcut(event: KeyboardEvent): void {
    if (readOnly) return;
    bar.keyDown(event);
    if (moveByKey(event)) return;
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.altKey || (key !== 'z' && key !== 'y')) return;
    if (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return;
    event.preventDefault();
    // As with the buttons: not while a change is being saved.
    if (bar.saving) return;
    step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
  }

  return (
    <>
      {frames.error !== null ? (
        <p role="alert" className={styles.note}>
          {t.screensFailed(frames.error)}{' '}
          <Button size="sm" variant="ghost" onClick={frames.reload}>
            {t.reload}
          </Button>
        </p>
      ) : null}
      {viewed ? (
        <p role="status" className={panelStyles.viewing}>
          <span>
            {viewing!.approved ? (
              <>
                <b>{t.viewingApproved(viewing!.revision)}</b>
                <span className={panelStyles.note}>{approvedCaption(viewed)}</span>
              </>
            ) : (
              <>
                <b>{t.viewingVersionOf(viewing!.revision, viewed.title)}</b>
                <span className={panelStyles.note}>{t.oldReadOnly}</span>
              </>
            )}
          </span>
          <Button size="sm" onClick={() => setViewing(null)}>
            {t.backToCurrent}
          </Button>
        </p>
      ) : null}
      {steps.notice && (!selection || selection.designId === steps.notice.designId) ? (
        <p role="alert" className={styles.note}>
          {steps.notice.text}
        </p>
      ) : null}
      {bar.lost !== null ? (
        <p role="alert" className={styles.note}>
          {bar.lost}
        </p>
      ) : null}
      <div className={panelStyles.area} data-element-area="" onKeyDown={shortcut}>
      {layersOpen ? (
        <Inspector title={t.layers} label={t.layers} side="left" onClose={() => setLayered(null)}>
          <LayerTree
            rows={rows}
            selected={elementId ?? null}
            onSelect={(row) => {
              pickLayer(selection!.path, chosen.id, rows.find((layer) => layer.id === row.id), true);
              // On a phone the sheet covers what was just picked.
              if (isMobile) setLayered(null);
            }}
          />
        </Inspector>
      ) : null}
      <div className={panelStyles.main}>
      {presented ? (
        <DeckView
          key={presented.id}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          designId={presented.id}
          revision={presented.revision}
          slides={decks[presented.id]!}
          start={selection?.designId === presented.id ? selection.slide?.id : undefined}
          onSlide={(slideId) => onSelection(selectionAt(presented.id, 'index.html', slideId))}
          onExit={() => setPresenting(null)}
        />
      ) : null}
      {/* Behind the presentation and not gone: coming back must not reload every screen. */}
      <div className={presented ? panelStyles.behind : panelStyles.front}>
      {approved && against && comparedApproval ? (
        <>
          <ChangeList comparison={against} />
          <DesignBoard
            key="approval"
            designs={approved.designs}
            active={null}
            onActive={() => {}}
            highlight={null}
            goTo={null}
            onLive={() => {}}
            onRetry={approved.retry}
            onSelectElement={() => {}}
            onNavigate={() => {}}
            tools={<p className={deliveryStyles.compareTitle}>{t.approvedVsCurrent(comparedApproval.title, against.approved, against.current)}</p>}
            actions={
              <Button size="sm" onClick={() => setAgainst(null)}>
                {t.stopComparing}
              </Button>
            }
          />
        </>
      ) : compared ? (
        <DesignBoard
          key="compare"
          designs={compared.designs}
          active={null}
          onActive={() => {}}
          highlight={null}
          goTo={null}
          onLive={() => {}}
          onRetry={compared.retry}
          onSelectElement={() => {}}
          onNavigate={() => {}}
          tools={<ToggleChips label={t.mode} options={modes()} value={mode} onChange={changeMode} />}
          actions={
            <Button size="sm" onClick={() => onComparing(null)}>
              {t.stopComparing}
            </Button>
          }
        />
      ) : (
      <DesignBoard
        layer={annotation ?? bar.layer}
        tools={readOnly ? null : <ToggleChips label={t.mode} options={modes()} value={mode} onChange={changeMode} />}
        designs={boardDesigns.map((design) => ({
          ...design,
          status: statusOf(design.id),
          screens: pinned(design.id, outlined(news?.designId === design.id ? marked(design.screens, news, onElement ? selection!.path : null) : design.screens, styled?.designId === design.id ? changed : {})),
          generating: jobs.some((job) => job.designId === design.id && !isDesignJobFinished(job.status)),
        }))}
        active={active}
        onActive={(key, clicked) => {
          if (key === null) return onSelection(null);
          if (key === active && !clicked) return;
          const { designId, path, slide } = partsOf(key);
          onSelection(selectionAt(designId, path, slide, null, clicked));
        }}
        highlight={selection?.element?.elementId ?? null}
        goTo={boardGoTo}
        onLive={onLive}
        onRetry={(key) => frames.retry(fileKeyOf(key))}
        actions={isMobile ? undefined : presentButton}
        onMoveSlide={
          mode === 'edit'
            ? (designId, slideId, to) => {
                const design = designOf(designId);
                if (design) slideEdit.run(design, { kind: 'move', slideId, to });
              }
            : undefined
        }
        // An element of an earlier version is not something to ask a change about.
        onSelectElement={(designId, path, element, slideId) => onSelection(selectionAt(designId, path, slideId, readOnly || viewing?.designId === designId ? null : element, true))}
        onNavigate={(designId, path) => {
          onSelection(selectionAt(designId, path));
          onGoTo(keyOf(designId, path));
        }}
        overlay={
          chosen ? (
            <ScreenToolbar
              orgSlug={orgSlug}
              projectSlug={projectSlug}
              design={chosen}
              path={chosenSlide ? t.slide(chosenSlide.number) : selection!.path}
              revision={viewing?.designId === chosen.id ? viewing.revision : chosen.revision}
              panel={panel}
              onPanel={openPanel}
              onStep={readOnly ? undefined : step}
              canStep={canStep && !steps.pending && !bar.saving}
              onRelease={isMobile ? () => onSelection(null) : undefined}
            />
          ) : null
        }
      />
      )}
      {!presented && !compared && front && !(isMobile && selection) ? (
        <DataStatus key={front.id} orgSlug={orgSlug} projectSlug={projectSlug} designId={front.id} revision={front.revision} onRefreshed={() => frames.refresh(front.id)} />
      ) : null}
      </div>
      {isMobile && !presented && deckId && !bar.inspector && !modePanel && !panel ? (
        <DeckSide slide={chosenSlide ?? null} error={slideEdit.error}>
          {presentButton}
          {slideButtons}
        </DeckSide>
      ) : null}
      </div>
      {!isMobile && !presented && chosenSlide && !compared && !against && !bar.inspector && !modePanel && !panel && !inspecting && !layersOpen ? (
        <DeckSide slide={chosenSlide} error={slideEdit.error}>
          {slideButtons}
        </DeckSide>
      ) : null}
      {bar.inspector ? (
        <Inspector title={isMobile ? t.properties(bar.inspector.title) : bar.inspector.title} onClose={() => setInspecting(false)}>
          {bar.inspector.body}
        </Inspector>
      ) : null}
      {mode === 'comment' && modePanel && !panel ? <DesignComments state={comments} designs={ordered} onGoTo={goToComment} onClose={() => setModePanel(false)} /> : null}
      {mode === 'annotate' && modePanel && !panel ? <Annotate marks={marks} tool={tool} onTool={setTool} onClear={() => onMarks([])} onClose={() => setModePanel(false)} ready={marking} /> : null}
      {inspecting && !panel && chosen && (elementId === undefined || bar.wholeScreen) && viewing?.designId !== chosen.id ? (
        <Inspector title={t.tweaks(chosen.title)} onClose={() => setInspecting(false)}>
          <Tweaks
            key={chosen.id}
            orgSlug={orgSlug}
            projectSlug={projectSlug}
            design={chosen}
            made={tweaked?.designId === chosen.id ? current(tweaked) : null}
            onTweaked={(change) => {
              steps.note(change.designId, change.revision);
              setTweaked(change);
              onHand?.(t.handTweak(change.revision));
            }}
            onChanged={onChanged}
            onUndo={() => {
              setTweaked(null);
              step('undo');
            }}
            busy={steps.pending}
          />
        </Inspector>
      ) : null}
      {panel && panelled ? (
        <DesignPanel
          kind={panel}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          design={panelled}
          path={last.current!.path}
          viewing={viewing}
          onViewing={(next) => {
            onComparing(null);
            setViewing(next);
          }}
          onCompare={(revision) => compare({ designId: panelled.id, path: last.current!.path, revision })}
          onChanged={onChanged}
          onClose={() => setPanel(null)}
          canRestore={!readOnly}
        />
      ) : null}
      </div>
    </>
  );
}
