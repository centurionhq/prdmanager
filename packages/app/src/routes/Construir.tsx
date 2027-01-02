/**
 * `/o/:orgSlug/p/:projectSlug/construir` (PRD-046 phase 1, SDD-140, canvas `Construir-Chat*.dc.html`): one
 * chat field to start from, then the conversation in the centre and the living document on the right (two
 * switchable views at 375 px). `construir/negocio` and `construir/producto` redirect here with `?tipo=`.
 * The kind is a hint for the agent and nothing is created until the person confirms it.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { can, construirDocumentKindSchema, type ConstruirDocumentKind } from '@prdm/contracts';
import { AgentChanges, Button, ChatComposer, ChatThread, ErrorState, JobStatus, QuestionCard, SketchPad, Skeleton, Tabs, TaskPlan, ToggleChips, isQuotaExhausted } from '../components/index.js';
import type { Attachments } from '../components/ChatComposer/ChatComposer.js';
import { SKETCH_FILE_NAME } from '../components/SketchPad/SketchPad.js';
import { projectBasePath } from '../components/shell/project-nav.js';
import { exportDownloadUrl, handoffUrl } from '../api/export.js';
import { errorMessage } from '../api/error-message.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { CONSTRUIR_KINDS } from '../lib/construir-kinds.js';
import { useMediaQuery } from '../lib/use-media-query.js';
import styles from './Construir.module.css';
import { CanvasTabs, CATALOG_TAB, DESIGN_TAB, DOCUMENT_TAB, SYSTEM_TAB } from './construir/CanvasTabs.js';
import { annotationLabel, annotationSuffix, annotationTarget, captureShots, type Mark } from './construir/annotations.js';
import { contextLabel, contextSuffix, contextTarget, type DesignContext } from './construir/design-context.js';
import { DesignChanges } from './construir/DesignChanges.js';
import { DuplicateCard } from './construir/DuplicateCard.js';
import { elementName } from './construir/design-work.js';
import type { HandMove } from './construir/element/use-element-toolbar.js';
import type { BoardSelection } from './construir/DesignTab.js';
import { DocumentPane } from './construir/DocumentPane.js';
import { ActionCard } from '../components/ActionCard/ActionCard.js';
import { deleteConstruirPreference, listConstruirConversations } from '../api/construir.js';
import { Preferences, type ProjectPreference } from './construir/Preferences.js';
import { createFromTemplate } from '../api/catalog.js';
import { CatalogPane } from './construir/catalog/CatalogPane.js';
import { ContentCard, isContentCard } from './construir/catalog/ContentCard.js';
import { UserContent } from './construir/catalog/UserContent.js';
import { PreferenceCard } from './construir/PreferenceCard.js';
import { ForkAction, ForkNotice } from './construir/ForkAction.js';
import { AttachedFiles, AttachmentNotice } from './construir/Attachments.js';
import type { ConstruirCardAnswer } from '@prdm/contracts';
import { SendCommentsCard } from './construir/SendCommentsCard.js';
import { DeliveryCard, isDeliveryCard } from './construir/delivery/DeliveryCard.js';
import { LinkedNote, type Linked } from './construir/delivery/LinkedNote.js';
import { Variants, variantsReady } from './construir/Variants.js';
import { VersionCard } from './construir/VersionCard.js';
import type { Comparison } from './construir/use-compare.js';
import type { ViewedRevision } from './construir/use-board-frames.js';
import { ExportJobs } from './construir/export/ExportJobs.js';
import { ExportMenu } from './construir/export/ExportMenu.js';
import { useExports } from './construir/export/use-exports.js';
import { ExchangeCard, isExchangeCard } from './construir/import/ExchangeCard.js';
import { ImportPreview } from './construir/import/ImportPreview.js';
import { useAttachments, type UseAttachments } from './construir/use-attachments.js';
import { RecentConversations } from './construir/RecentConversations.js';
import { SystemActions } from './construir/system/SystemActions.js';
import { SystemCard } from './construir/system/SystemCard.js';
import { safeName } from './construir/system/system-files.js';
import { useSystemCanvas } from './construir/system/use-system-canvas.js';
import { useSystemStudio, type SystemStudio } from './construir/system/use-system-studio.js';
import { useConversation, type MessageExtra, type UseConversation } from './construir/use-conversation.js';
import { useDesigns, type UseDesigns } from './construir/use-designs.js';
import { usePoll } from './construir/use-poll.js';
import { exceedsQueue } from '../components/QuestionCard/DesignsCard.js';
import { useProjectShellContext } from './ProjectShell.js';
import { construirMessages } from './construir/construir.messages.js';

function NoPermission({ documentsPath }: { readonly documentsPath: string }): ReactElement {
  const navigate = useNavigate();
  const t = construirMessages();
  return (
    <div className={styles.blocked}>
      <h1 className={styles.blockedTitle}>{t.noPermissionTitle}</h1>
      <p className={styles.lead}>{t.noPermissionBody}</p>
      <Button variant="primary" onClick={() => void navigate(documentsPath)}>
        {t.viewDocuments}
      </Button>
    </div>
  );
}

const NO_CHANGES = { edits: [], onUndo: () => {}, error: null, disabled: true } as const;
const nothing = (): void => {};

/** An opened document for someone who cannot use the agent (WO-1227): the same two columns, with the notice
 * where the conversation would be, and the document and its designs to look at. */
function ReadOnlyDocument({ documentRef }: { readonly documentRef: string }): ReactElement {
  const { orgSlug, projectSlug, project, subject } = useProjectShellContext();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [view, setView] = useState('document');
  const [activeTab, setActiveTab] = useState(DOCUMENT_TAB);
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const [viewing, setViewing] = useState<ViewedRevision | null>(null);
  const [comparing, setComparing] = useState<Comparison | null>(null);
  const designs = useDesigns(orgSlug, projectSlug, null, 0, documentRef);
  const studio = useSystemStudio(orgSlug, projectSlug, subject);
  const t = construirMessages();

  const notice = (
    <div className={styles.blocked}>
      <h1 className={styles.blockedTitle}>{t.noPermissionTitle}</h1>
      <p className={styles.lead}>{t.readOnlyBody}</p>
    </div>
  );
  const pane = (
    <DocumentPane orgSlug={orgSlug} projectSlug={projectSlug} projectId={project.id} subject={subject} documentRef={documentRef} requirements={null} revision={0} conversationId={null} onJustify={async () => {}} changes={NO_CHANGES} />
  );
  const canvas = designs.available ? (
    <CanvasTabs readOnly orgSlug={orgSlug} projectSlug={projectSlug} document={pane} designs={designs} studio={studio} activeTab={activeTab} onTab={setActiveTab} selection={selection} onSelection={setSelection} viewing={viewing} onViewing={setViewing} comparing={comparing} onComparing={setComparing} onHand={nothing} />
  ) : (
    pane
  );

  if (!isMobile) {
    return (
      <div className={styles.workspace}>
        <div className={styles.column}>{notice}</div>
        <aside aria-label={t.document} className={`${styles.document} ${styles.wide}`}>
          {canvas}
        </aside>
      </div>
    );
  }
  return (
    <div className={`${styles.workspace} ${styles.stacked}`}>
      <Tabs
        ariaLabel={t.view}
        idPrefix="construir"
        activeId={view}
        onChange={setView}
        classNames={{ wrapper: styles.views, tablist: styles.tablist, tab: (selected) => (selected ? styles.tabSelected! : styles.tab!), panel: styles.panel }}
        tabs={[
          { id: 'chat', label: t.conversation, panel: notice },
          { id: 'document', label: t.document, panel: canvas, keepMounted: true },
        ]}
      />
    </div>
  );
}

interface EntryProps {
  readonly kind: ConstruirDocumentKind | null;
  readonly onKind: (kind: ConstruirDocumentKind | null) => void;
  readonly onSend: (text: string) => void;
  readonly attachments: Attachments;
  /** The earlier conversations, below what starts a new one. */
  readonly earlier: ReactElement;
}

function Entry({ kind, onKind, onSend, attachments, earlier }: EntryProps): ReactElement {
  const t = construirMessages();
  const kinds = construirDocumentKindSchema.options.map((value) => ({ value, label: CONSTRUIR_KINDS[value].chip }));
  return (
    <div className={styles.entry}>
      <h1 className={styles.entryTitle}>{t.entryTitle}</h1>
      <p className={styles.lead}>{t.entryLead}</p>
      <ChatComposer onSend={onSend} attachments={attachments} rows={4} placeholder={t.entryPlaceholder} />
      <ToggleChips label={t.entryKinds} options={kinds} value={kind} onChange={onKind} />
      {earlier}
    </div>
  );
}

const MOBILE_QUERY = '(max-width: 767px)';

interface WorkspaceProps {
  readonly conversation: UseConversation;
  readonly onNew: () => void;
  /** Takes the screen to another conversation. */
  readonly onOpen: (conversationId: string) => void;
  readonly attachments: UseAttachments;
  /** The document the person opened, whether or not its conversation has started. */
  readonly documentRef: string | null;
}

/** What goes with a message about design systems: the one that is open and the names of the attached files. */
function messageExtra(systemId: string | undefined, files: readonly File[]): MessageExtra {
  return { ...(systemId ? { designSystemId: systemId } : {}), ...(files.length > 0 ? { files: files.map((file) => safeName(file.name)) } : {}) };
}

function ConversationHeader({ conversation, onNew }: Pick<WorkspaceProps, 'conversation' | 'onNew'>): ReactElement {
  const t = construirMessages();
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>{conversation.conversation?.title ?? t.conversation}</h1>
      <Button variant="ghost" onClick={onNew}>
        {t.newConversation}
      </Button>
    </header>
  );
}

interface ChatProps {
  readonly conversation: UseConversation;
  readonly designs: UseDesigns;
  readonly studio: SystemStudio;
  readonly context: DesignContext | null;
  readonly onRemoveContext: () => void;
  /** The document section the next message is about. */
  readonly section: string | null;
  readonly onSection: (section: string | null) => void;
  readonly onOpenDesign: (designId: string) => void;
  readonly focusRequest: number;
  readonly attachments: Attachments;
  /** The design system the chip says is open. */
  readonly openSystem: { readonly id: string; readonly name: string } | null;
  readonly onRemoveSystem: () => void;
  /** What the agent did to the designs, with its undo. */
  readonly designChanges: ReactElement;
  /** The exports being made or finished. */
  readonly exportJobs: ReactElement;
  /** The card of the earlier version being looked at. */
  readonly versionCard: ReactElement | null;
  /** What was marked on the screens, which goes with the next message as text. */
  readonly marks: readonly Mark[];
  readonly onClearMarks: () => void;
  /** Uploads the attached files, when there are any, before a message goes. */
  readonly upload: (conversationId: string) => Promise<void>;
  readonly capture: UseAttachments['capture'];
  /** What could not be attached. */
  readonly notice: ReactElement;
  /** What the canvas asked for that is confirmed here. */
  readonly asked: ReactElement | null;
  /** What associating a design did, with its way back. */
  readonly linkedNote: ReactElement | null;
  /** What goes under each saved message of the agent. */
  readonly afterMessage: (messageId: string) => ReactElement | null;
}

/** The design jobs, in the thread where they were asked for. */
function DesignJobs({ designs, onOpen }: { readonly designs: UseDesigns; readonly onOpen: (designId: string) => void }): ReactElement {
  const actions = { onCancel: designs.cancel, onRetry: designs.retry, onDismiss: designs.dismiss, onSettle: designs.settle, onOpen };
  return (
    <>
      {designs.disabledReason !== null ? <JobStatus title="" job={null} disabledReason={designs.disabledReason} {...actions} /> : null}
      {/* In the order they were asked, as the conversation reads. */}
      {[...designs.jobs].reverse().map((job) => (
        <JobStatus key={job.id} title={designs.designs.find((design) => design.id === job.designId)?.title ?? construirMessages().design} job={job} {...actions} />
      ))}
    </>
  );
}

function Chat({ conversation, designs, studio, context, onRemoveContext, section, onSection, onOpenDesign, focusRequest, attachments, openSystem, onRemoveSystem, designChanges, exportJobs, upload, capture, notice, marks, onClearMarks, versionCard, linkedNote, afterMessage, asked }: ChatProps): ReactElement {
  const { state, send, answer, stop, undo, undoing, undoError } = conversation;
  const quotaSpent = isQuotaExhausted(state.error);
  const proposal = state.card?.kind === 'confirm' && state.card.action === 'design_system' ? state.card : null;
  const choice = state.card?.kind === 'confirm' && state.card.action === 'choose_variant' ? state.card : null;
  const reply: typeof answer = (given) => {
    // The files were for this card: they do not go on to the next message.
    if (proposal?.change.operation === 'from_files' || proposal?.change.operation === 'import') attachments.files.forEach(attachments.onRemove);
    answer(given);
  };
  const t = construirMessages();
  const many = state.card?.kind === 'confirm' && state.card.action === 'generate_design' && state.card.alsoDesigns ? state.card : null;
  // The room left is read when the card arrives, and again while the card waits for the queue.
  useEffect(() => {
    if (many) designs.reload();
  }, [many?.id]);
  usePoll(many !== null && exceedsQueue(many, designs.room), many?.id ?? '', async () => {
    designs.reload();
    return false;
  });
  const about = !context ? t.askAnything : t.askAbout(context.element ? elementName(context.element.label).this : t.thisDesign);
  const marked = marks.length > 0;
  const placeholder = quotaSpent ? t.quotaSpent : state.busy ? t.waitOrStop : marked ? t.askAboutMarks : about;

  return (
    <section aria-label={t.chatRegion} className={styles.chat}>
      <ChatThread
        items={state.items}
        busy={state.busy}
        elapsedMs={state.elapsedMs}
        reasoningChars={state.reasoningChars}
        finishReason={state.finishReason}
        error={state.error}
        afterMessage={afterMessage}
        onContinue={() => send(t.continueMessage, null)}
      >
        {state.plan ? <TaskPlan plan={state.plan} stopped={state.finishReason === 'aborted' || state.finishReason === 'interrupted'} /> : null}
        <AgentChanges edits={state.edits} onUndo={undo} error={undoError} disabled={state.busy || undoing} />
        {linkedNote}
        {state.card ? <QuestionCard card={state.card} onAnswer={answer} disabled={state.busy} room={designs.room} /> : null}
        {state.card && isDeliveryCard(state.card) ? <DeliveryCard key={state.card.id} card={state.card} onAnswer={answer} disabled={state.busy} /> : null}
        {state.card && isContentCard(state.card) ? <ContentCard key={state.card.id} card={state.card} onAnswer={answer} disabled={state.busy} /> : null}
        {state.card && isExchangeCard(state.card) ? <ExchangeCard key={state.card.id} card={state.card} onAnswer={answer} disabled={state.busy} /> : null}
        {proposal ? <SystemCard card={proposal} studio={studio} files={attachments.files} onAnswer={reply} disabled={state.busy} /> : null}
        {state.card?.kind === 'confirm' && (state.card.action === 'save_preference' || state.card.action === 'forget_preference') ? (
          <PreferenceCard key={state.card.id} card={state.card} onAnswer={answer} disabled={state.busy} />
        ) : null}
        {state.card?.kind === 'confirm' && state.card.action === 'duplicate_design' ? <DuplicateCard key={state.card.id} card={state.card} onAnswer={answer} disabled={state.busy} /> : null}
        {state.card?.kind === 'confirm' && state.card.action === 'send_comments' ? <SendCommentsCard card={state.card} onAnswer={answer} disabled={state.busy} /> : null}
        <DesignJobs designs={designs} onOpen={onOpenDesign} />
        {choice && variantsReady(choice, designs.designs, designs.jobs) ? (
          <Variants key={choice.id} card={choice} onAnswer={answer} disabled={state.busy} />
        ) : null}
        {exportJobs}
        {notice}
        {designChanges}
        {versionCard}
        {asked}
        <SystemActions studio={studio} />
      </ChatThread>
      {/* Mounting mid-turn means the person just sent from the empty screen: the focus follows them here. */}
      <ChatComposer
        autoFocus={state.busy}
        focusRequest={focusRequest}
        onSend={(text) => {
          studio.ask(null);
          // What was marked says more than what is merely picked, and takes its place.
          const about = marked ? { suffix: annotationSuffix(marks), target: annotationTarget(marks) } : context ? { suffix: contextSuffix(context), target: contextTarget(context) } : null;
          const shots = marked ? captureShots(marks) : [];
          send(`${text}${about?.suffix ?? ''}`, null, section, about?.target, messageExtra(about ? undefined : openSystem?.id, attachments.files), async (id) => {
            await upload(id);
            // The picture of what was marked goes with the message, for people (WO-1074).
            if (shots.length > 0) await capture(id, shots);
          });
          // What was attached goes with one message.
          if (context) onRemoveContext();
          onClearMarks();
          onSection(null);
        }}
        busy={state.busy}
        onStop={stop}
        disabled={quotaSpent}
        placeholder={placeholder}
        attachments={attachments}
        context={
          marked
            ? { label: annotationLabel(marks), onRemove: onClearMarks }
            : context
            // A picked element has its own bar by the element: the keyboard stays with it (SDD-163, E-9).
            ? { label: contextLabel(context), onRemove: onRemoveContext, keepFocus: context.element !== null }
            : openSystem
              ? { label: t.systemContext(openSystem.name), onRemove: onRemoveSystem }
              : section === null
                ? null
                : { label: t.sectionContext(section), onRemove: () => onSection(null) }
        }
        reserved={marked ? annotationSuffix(marks).length : context ? contextSuffix(context).length : 0}
      />
    </section>
  );
}

function Workspace({ conversation, onNew, onOpen, attachments, documentRef }: WorkspaceProps): ReactElement {
  const { orgSlug, projectSlug, project, subject, personName } = useProjectShellContext();
  const { state, revision, undo, undoing, undoError } = conversation;
  const t = construirMessages();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [params] = useSearchParams();
  const editing = params.has('editor') || params.has('panel');
  // Whoever opened a document came to see it.
  const [view, setView] = useState(documentRef !== null || editing ? 'document' : 'chat');
  // What a restored conversation already had written is not news.
  const [seenEdits, setSeenEdits] = useState(state.edits.length);
  const unseen = view === 'document' ? 0 : state.edits.length - seenEdits;

  useEffect(() => {
    if (view === 'document') setSeenEdits(state.edits.length);
  }, [view, state.edits.length]);

  const designs = useDesigns(orgSlug, projectSlug, conversation.conversationId, revision, documentRef);
  const studio = useSystemStudio(orgSlug, projectSlug, subject);
  const exporting = useExports(orgSlug, projectSlug, designs.designs, revision);
  const [activeTab, setActiveTab] = useState(DOCUMENT_TAB);
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const [section, setSection] = useState<string | null>(null);
  const chosen = activeTab === DESIGN_TAB ? designs.designs.find((design) => design.id === selection?.designId) : undefined;
  // Its conversation is another one: asking this agent about it would find nothing.
  const foreign = chosen !== undefined && designs.foreign.includes(chosen.id);
  const context: DesignContext | null = chosen && !foreign && selection?.picked ? { designId: chosen.id, title: chosen.title, path: selection!.path, element: selection!.element, slide: selection!.slide?.number } : null;
  /** The design the person asked to see from its finished job; `at` tells one request from the next. */
  const [openRequest, setOpenRequest] = useState<{ designId: string; panel?: 'versions'; at: number } | null>(null);
  const designsSeen = useRef(false);
  /** Set while the conversation is known to have no design: the first one then arrives in front of the person. */
  const hadNone = useRef(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [unlocks, setUnlocks] = useState(0);
  const [moved, setMoved] = useState<HandMove | null>(null);
  const [forgetting, setForgetting] = useState<ProjectPreference | null>(null);
  const [forgotten, setForgotten] = useState(0);
  /** A template the person picked in the gallery: the chat asks before anything is created. */
  const [copying, setCopying] = useState<{ id: string; name: string } | null>(null);
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  /** The drawing surface the chat asked for, over the canvas. */
  const [sketching, setSketching] = useState(false);
  const [viewing, setViewing] = useState<ViewedRevision | null>(null);
  const [comparing, setComparing] = useState<Comparison | null>(null);
  /** The association the person last confirmed, while the design stays there. */
  const [linked, setLinked] = useState<Linked | null>(null);
  const linkedNow = !state.busy && linked && designs.designs.find((design) => design.id === linked.designId)?.docId === linked.docId ? linked : null;

  function answered(card: typeof state.card, given: ConstruirCardAnswer): void {
    if (card?.kind !== 'confirm' || card.action !== 'link_design' || given.kind !== 'confirm' || !given.confirmed) return;
    const before = designs.designs.find((design) => design.id === card.designId);
    setLinked({
      designId: card.designId,
      title: card.title,
      docId: card.docId,
      sectionAnchor: card.sectionAnchor ?? null,
      previous: { docId: before?.docId ?? null, sectionAnchor: before?.sectionAnchor ?? null },
    });
  }

  // The first design to appear is shown: the person asked for it and is waiting to see it.
  useEffect(() => {
    if (designs.available && designs.designs.length === 0) hadNone.current = true;
    if (designsSeen.current || designs.designs.length === 0) return;
    designsSeen.current = true;
    // The designs the opened document already had wait in their tab: the document is what was opened.
    if (documentRef !== null && !hadNone.current) return;
    // It was asked for in the chat, and the card that asked has just gone: the keyboard stays there.
    if (hadNone.current && !isMobile) setFocusRequest((n) => n + 1);
    setActiveTab(DESIGN_TAB);
    setSection(null);
  }, [designs.available, designs.designs.length]);

  // What the conversation says about design systems is seen in their tab; the person opens it on a phone.
  useSystemCanvas(studio, state, () => {
    setActiveTab(SYSTEM_TAB);
    setSection(null);
    setExpanded(false);
  });
  const [removedSystem, setRemovedSystem] = useState<string | null>(null);
  const reviewing = state.card?.kind === 'confirm' && state.card.action === 'review_user_content' ? state.card.contentId : null;
  // What is to be approved is read at the right.
  useEffect(() => {
    if (reviewing) setActiveTab(CATALOG_TAB);
  }, [reviewing]);
  const openSystem = activeTab === SYSTEM_TAB && studio.screen.kind === 'editor' && studio.screen.id !== removedSystem ? studio.screen : null;

  function changeTab(tab: string): void {
    setActiveTab(tab);
    setRemovedSystem(null);
    // A message is about one thing: moving to a design leaves the document section behind.
    if (tab !== DOCUMENT_TAB) setSection(null);
  }

  /** The chosen screen stays chosen; it just stops going with the message. */
  function unpick(): void {
    setSelection((now) => (now?.picked ? { ...now, picked: false } : now));
  }

  function useAsContext(title: string): void {
    setSection(title);
    setView('chat');
  }

  // A change the turn just made is read at once: the board updates those screens and no others.
  useEffect(() => {
    if (state.copy) designs.reload();
  }, [state.copy?.designId]);

  useEffect(() => {
    if (state.designWork?.revision != null) designs.reload();
  }, [state.designWork?.designId, state.designWork?.revision]);

  // Asked for in the chat: the canvas is brought to the front, as with anything opened from there.
  useEffect(() => {
    if (!state.layers) return;
    changeTab(DESIGN_TAB);
    setView('document');
    setExpanded(false);
  }, [state.layers?.at]);

  useEffect(() => {
    if (!state.present) return;
    changeTab(DESIGN_TAB);
    setView('document');
    setExpanded(false);
  }, [state.present?.at]);

  useEffect(() => {
    if (!state.approval) return;
    changeTab(DESIGN_TAB);
    setView('document');
    setExpanded(false);
  }, [state.approval?.at]);

  useEffect(() => {
    if (!state.version) return;
    changeTab(DESIGN_TAB);
    // On a phone the card to restore is in the chat: the person opens the canvas from there.
    setExpanded(false);
    if (!isMobile) setView('document');
  }, [state.version?.at]);

  useEffect(() => {
    if (!state.sketch) return;
    setSketching(true);
    setView('document');
    setExpanded(false);
  }, [state.sketch?.at]);

  // The full editor needs the room of the three columns it has: the chat steps aside until it is left.
  useEffect(() => {
    if (!editing) return setExpanded(false);
    setActiveTab(DOCUMENT_TAB);
    setView('document');
    setExpanded(true);
  }, [editing]);

  const viewed = designs.designs.find((design) => design.id === viewing?.designId);

  function openDesign(designId: string, panel?: 'versions'): void {
    changeTab(DESIGN_TAB);
    setOpenRequest((last) => ({ designId, panel, at: (last?.at ?? 0) + 1 }));
    setView('document');
  }

  /** The element stays picked: its chip is already on the field the keyboard goes to. */
  function askInChat(): void {
    setView('chat');
    setExpanded(false);
    setFocusRequest((n) => n + 1);
  }

  const forkedFromId = conversation.conversation?.forkedFromId;
  const header = (
    <>
      <ConversationHeader conversation={conversation} onNew={onNew} />
      {forkedFromId ? <ForkNotice key={forkedFromId} orgSlug={orgSlug} projectSlug={projectSlug} forkedFromId={forkedFromId} onOpen={onOpen} /> : null}
    </>
  );
  const chat = (
    <Chat
      conversation={{
        ...conversation,
        answer: (given) => {
          answered(state.card, given);
          conversation.answer(given);
        },
      }}
      linkedNote={
        linkedNow ? (
          <LinkedNote
            key={`${linkedNow.designId}:${linkedNow.docId}`}
            orgSlug={orgSlug}
            projectSlug={projectSlug}
            linked={linkedNow}
            onUndone={() => {
              setLinked(null);
              designs.reload();
            }}
          />
        ) : null
      }
      designs={designs}
      studio={studio}
      context={context}
      afterMessage={(messageId) =>
        conversation.conversationId ? <ForkAction orgSlug={orgSlug} projectSlug={projectSlug} conversationId={conversation.conversationId} messageId={messageId} onForked={onOpen} /> : null
      }
      asked={
        copying ? (
          <ActionCard
            key={copying.id}
            title={t.createFromExample}
            accept={t.createDesign}
            dismiss={t.no}
            onDismiss={() => setCopying(null)}
            onAccept={async () => {
              await createFromTemplate(orgSlug, projectSlug, copying.id, conversation.conversationId ?? null).catch((error: unknown) => {
                throw new Error(errorMessage(error));
              });
              setCopying(null);
              designs.reload();
              setActiveTab(DESIGN_TAB);
              conversation.note(t.createdFromExample(personName, copying.name), 'done');
            }}
          >
            <p>{t.copyExample(copying.name)}</p>
          </ActionCard>
        ) : forgetting ? (
          <ActionCard
            key={forgetting.id}
            title={t.forgetPreference}
            accept={t.delete}
            dismiss={t.cancel}
            onDismiss={() => setForgetting(null)}
            onAccept={async () => {
              await deleteConstruirPreference(orgSlug, projectSlug, forgetting.id).catch((error: unknown) => {
                throw new Error(errorMessage(error));
              });
              setForgetting(null);
              setForgotten((n) => n + 1);
              conversation.note(t.deletedPreference(personName), 'done');
            }}
          >
            <p>{t.forgetBody(forgetting.text)}</p>
          </ActionCard>
        ) : null
      }
      versionCard={
        viewed && !viewing!.approved ? (
          <VersionCard key={`${viewed.id}:${viewing!.revision}`} orgSlug={orgSlug} projectSlug={projectSlug} designId={viewed.id} current={viewed.revision} revision={viewing!.revision} onLeave={() => setViewing(null)} onChanged={designs.reload} />
        ) : null
      }
      marks={marks}
      onClearMarks={() => setMarks([])}
      onRemoveContext={unpick}
      section={section}
      onSection={setSection}
      onOpenDesign={openDesign}
      focusRequest={focusRequest}
      attachments={attachments.field}
      upload={attachments.upload}
      capture={attachments.capture}
      notice={<AttachmentNotice refused={attachments.refused} unreadable={attachments.unreadable} />}
      exportJobs={<ExportJobs
          jobs={exporting.jobs}
          finished={exporting.finished}
          onCancel={exporting.cancel}
          onRetry={exporting.retry}
          downloadUrl={(job) => exportDownloadUrl(orgSlug, projectSlug, job)}
          handoffUrl={(designId) => handoffUrl(orgSlug, projectSlug, designId)}
        />}
      openSystem={openSystem}
      onRemoveSystem={() => setRemovedSystem(openSystem?.id ?? null)}
      designChanges={
        <DesignChanges
          moved={moved}
          conversationId={conversation.conversationId}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          designs={designs.designs}
          state={state}
          label={(designId, elementId) => (selection?.designId === designId && selection.element?.elementId === elementId ? selection.element.label : undefined)}
          onChanged={designs.reload}
          onVersions={(designId) => openDesign(designId, 'versions')}
          onRetry={conversation.retry}
          onUnlocked={() => setUnlocks((n) => n + 1)}
        />
      }
    />
  );
  const pane = (
    <DocumentPane
      orgSlug={orgSlug}
      projectSlug={projectSlug}
      projectId={project.id}
      subject={subject}
      documentRef={documentRef ?? conversation.conversation?.docId ?? state.requirements?.docId ?? state.edits.at(-1)?.docId ?? null}
      requirements={state.requirements}
      revision={revision}
      conversationId={conversation.conversationId}
      onJustify={conversation.justify}
      onUseAsContext={useAsContext}
      changes={{ edits: state.edits, onUndo: undo, error: undoError, disabled: state.busy || undoing }}
      editorTitle={isMobile ? 'h2' : 'h1'}
    />
  );
  const front = designs.designs.find((design) => design.id === selection?.designId) ?? designs.designs[0];
  const frontExports = front ? exporting.byDesign[front.id] : undefined;
  // On a phone the board has no height to spare while a screen is in hand: its bar and the element's need it.
  const exportMenu =
    front && frontExports && !(isMobile && selection) ? (
      <ExportMenu
        key={front.id}
        design={front}
        state={frontExports}
        error={exporting.error}
        downloadUrl={(job) => exportDownloadUrl(orgSlug, projectSlug, job)}
        handoffUrl={(designId) => handoffUrl(orgSlug, projectSlug, designId)}
        onExport={(request) => {
          // The screen in front is the one exported, where a format takes one.
          const screen = selection?.designId === front.id && ['html', 'png', 'react', 'webm'].includes(request.format) ? selection.path : undefined;
          exporting.ask(front.id, screen ? { ...request, screen } : request);
        }}
      />
    ) : null;
  const imported = state.card?.kind === 'confirm' && state.card.action === 'create_imported_design' && conversation.conversationId ? state.card : null;
  const board = designs.available ? (
    <CanvasTabs note={foreign ? t.foreignDesign : null} orgSlug={orgSlug} projectSlug={projectSlug} document={pane} designs={designs} studio={studio} activeTab={activeTab} onTab={changeTab} selection={selection} onSelection={setSelection} openRequest={openRequest} work={state.designWork} layers={state.layers} present={state.present} onMoved={setMoved} onHand={(text, byPerson) => conversation.note(byPerson ? t.handNote(personName, text) : text, byPerson ? 'skipped' : 'done')} expanded={expanded} onExpanded={isMobile ? undefined : setExpanded} onAsk={askInChat} unlocks={unlocks} marks={marks} onMarks={setMarks} viewing={viewing} onViewing={setViewing} comparing={comparing} onComparing={setComparing} version={state.version} approval={state.approval} exporting={exportMenu} attached={<AttachedFiles files={attachments.uploaded} />} catalog={
      <CatalogPane
        orgSlug={orgSlug}
        projectSlug={projectSlug}
        version={revision}
        showOwn={reviewing !== null}
        own={<UserContent orgSlug={orgSlug} projectSlug={projectSlug} version={revision} reviewing={reviewing} />}
        onUse={(template) => {
          setCopying(template);
          setView('chat');
          setExpanded(false);
        }}
        preferences={
          <Preferences
            orgSlug={orgSlug}
            projectSlug={projectSlug}
            version={revision + forgotten}
            onForget={(preference) => {
              setForgetting(preference);
              setView('chat');
              setExpanded(false);
            }}
          />
        }
      />
    } />
  ) : (
    <>
      {designs.error !== null ? (
        <p role="status" className={styles.designError}>
          {t.designsFailed(designs.error)}{' '}
          <Button size="sm" variant="ghost" onClick={designs.reload}>
            {t.reload}
          </Button>
        </p>
      ) : null}
      {pane}
    </>
  );
  // What an import brought is looked at before it exists; the canvas stays mounted behind it.
  const canvas = (
    <>
      {imported ? <ImportPreview orgSlug={orgSlug} projectSlug={projectSlug} conversationId={conversation.conversationId!} card={imported} /> : null}
      {sketching ? (
        <SketchPad
          onClose={() => {
            setSketching(false);
            askInChat();
          }}
          onAttach={(svg) => {
            attachments.field.onAdd([new File([svg], SKETCH_FILE_NAME, { type: 'image/svg+xml' })]);
            setSketching(false);
            askInChat();
          }}
        />
      ) : null}
      <div className={imported || sketching ? styles.behind : styles.front}>{board}</div>
    </>
  );
  const hasDesigns = designs.designs.length > 0;
  const canvasName = hasDesigns ? t.canvas : t.document;

  if (!isMobile) {
    return (
      <div className={styles.workspace}>
        <div className={styles.column} hidden={expanded}>
          {header}
          {chat}
        </div>
        <aside aria-label={hasDesigns ? t.canvas : t.liveDocument} className={[styles.document, hasDesigns ? styles.wide : null, expanded ? styles.expanded : null].filter(Boolean).join(' ')}>
          {canvas}
        </aside>
      </div>
    );
  }

  return (
    <div className={`${styles.workspace} ${styles.stacked}`}>
      {header}
      <Tabs
        ariaLabel={t.view}
        idPrefix="construir"
        activeId={view}
        onChange={setView}
        classNames={{ wrapper: styles.views, tablist: styles.tablist, tab: (selected) => (selected ? styles.tabSelected! : styles.tab!), panel: styles.panel }}
        tabs={[
          // Both stay mounted: switching views must not drop the turn or the live document.
          { id: 'chat', label: t.conversation, panel: chat, keepMounted: true },
          {
            id: 'document',
            label: unseen > 0 ? t.canvasWithChanges(canvasName, unseen) : canvasName,
            panel: canvas,
            keepMounted: true,
          },
        ]}
      />
    </div>
  );
}

export function Construir(): ReactElement {
  const [params] = useSearchParams();
  const documentRef = params.get('documento');
  // Another document is another conversation: the screen starts over.
  return <ConstruirScreen key={documentRef ?? ''} documentRef={documentRef} />;
}

/** The person's last conversation about the document they opened, put in the address before anything is drawn.
 * Returns `false` while it is being looked for. Not finding it never blocks: a new one is then started. */
function useDocumentConversation(orgSlug: string, projectSlug: string, documentRef: string | null, wanted: boolean): boolean {
  const [params, setParams] = useSearchParams();
  const [looking] = useState(() => wanted && documentRef !== null && !params.has('conversacion'));
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!looking) return undefined;
    let cancelled = false;
    const settle = (id: string | undefined): void => {
      if (cancelled) return;
      if (id) {
        setParams(
          (next) => {
            next.set('conversacion', id);
            return next;
          },
          { replace: true },
        );
      }
      setDone(true);
    };
    listConstruirConversations(orgSlug, projectSlug, documentRef!).then(
      // A server that does not narrow the list yet answers with all of them.
      (list) => settle(list.conversations.find((conversation) => conversation.docId === documentRef)?.id),
      () => settle(undefined),
    );
    return () => {
      cancelled = true;
    };
  }, [looking, orgSlug, projectSlug, documentRef]);

  return !looking || done;
}

function ConstruirScreen({ documentRef }: { readonly documentRef: string | null }): ReactElement {
  const { orgSlug, projectSlug, subject } = useProjectShellContext();
  const t = construirMessages();
  useDocumentTitle(documentRef ?? t.pageTitle);
  const [params, setParams] = useSearchParams();
  const preselected = construirDocumentKindSchema.safeParse(params.get('tipo'));
  const [kind, setKind] = useState<ConstruirDocumentKind | null>(preselected.success ? preselected.data : null);
  const allowed = can(subject, 'use_agent') && can(subject, 'edit_document');
  const [opened, setOpened] = useState(0);
  const attachments = useAttachments(orgSlug, projectSlug);
  const found = useDocumentConversation(orgSlug, projectSlug, documentRef, allowed);
  const conversation = useConversation(orgSlug, projectSlug, allowed ? params.get('conversacion') : null, documentRef);
  const { conversationId, isCurrent, state, restoring } = conversation;

  useEffect(() => {
    // This may run after «Nueva conversación» was pressed and before that is drawn.
    if (!conversationId || !isCurrent(conversationId) || params.get('conversacion') === conversationId) return;
    setParams(
      (next) => {
        next.set('conversacion', conversationId);
        return next;
      },
      { replace: true },
    );
  }, [conversationId, isCurrent, params, setParams]);

  useEffect(() => {
    if (conversationId) attachments.load(conversationId);
  }, [conversationId]);

  // A hand-written or stale address: the agent writes in its own document, so that is the one to show.
  const about = conversation.conversation;
  const mismatched = documentRef !== null && about !== null && about.id === params.get('conversacion') && about.docId !== documentRef;
  useEffect(() => {
    if (!mismatched) return;
    setParams(
      (next) => {
        next.delete('documento');
        return next;
      },
      { replace: true },
    );
  }, [mismatched, setParams]);

  if (!allowed) {
    return documentRef !== null ? <ReadOnlyDocument documentRef={documentRef} /> : <NoPermission documentsPath={`${projectBasePath(orgSlug, projectSlug)}/documents`} />;
  }

  function startOver(): void {
    conversation.reset();
    setKind(null);
    attachments.reset();
    setParams({}, { replace: true });
  }

  if (!found || restoring || mismatched) return <Skeleton rows={6} />;
  if (conversation.restoreError) {
    return (
      <div className={styles.entry}>
        <ErrorState title={t.openFailed} body={conversation.restoreError} onRetry={conversation.retryRestore} />
        <Button onClick={startOver}>{t.newConversation}</Button>
      </div>
    );
  }
  if (documentRef === null && state.items.length === 0 && state.card === null && !conversation.conversation?.documentId) {
    const earlier = <RecentConversations orgSlug={orgSlug} projectSlug={projectSlug} onOpen={(id) => setParams({ conversacion: id })} />;
    return <Entry kind={kind} onKind={setKind} onSend={(text) => conversation.send(text, kind, null, undefined, messageExtra(undefined, attachments.field.files), attachments.upload)} attachments={attachments.field} earlier={earlier} />;
  }

  // Going to another conversation starts the workspace over: what is selected belongs to the one that was left.
  const openOther = (id: string): void => {
    setOpened((n) => n + 1);
    attachments.reset();
    setParams({ conversacion: id });
  };
  return <Workspace key={opened} conversation={conversation} onNew={startOver} onOpen={openOther} attachments={attachments} documentRef={documentRef} />;
}
