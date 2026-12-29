/**
 * `/o/:orgSlug/p/:projectSlug/construir` (PRD-046 phase 1, SDD-140, canvas `Construir-Chat*.dc.html`): one
 * chat field to start from, then the conversation in the centre and the living document on the right (two
 * switchable views at 375 px). `construir/negocio` and `construir/producto` redirect here with `?tipo=`.
 * The kind is a hint for the agent and nothing is created until the person confirms it.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { can, construirDocumentKindSchema, type ConstruirDocumentKind } from '@prdm/contracts';
import { AgentChanges, Button, ChatComposer, ChatThread, ErrorState, JobStatus, QuestionCard, Skeleton, Tabs, TaskPlan, ToggleChips, isQuotaExhausted } from '../components/index.js';
import { projectBasePath } from '../components/shell/project-nav.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useMediaQuery } from '../lib/use-media-query.js';
import styles from './Construir.module.css';
import { CanvasTabs, DESIGN_TAB, DOCUMENT_TAB, SYSTEM_TAB } from './construir/CanvasTabs.js';
import { contextLabel, contextSuffix, contextTarget, type DesignContext } from './construir/design-context.js';
import type { BoardSelection } from './construir/DesignTab.js';
import { DocumentPane } from './construir/DocumentPane.js';
import { RecentConversations } from './construir/RecentConversations.js';
import { SystemActions } from './construir/system/SystemActions.js';
import { useSystemStudio, type SystemStudio } from './construir/system/use-system-studio.js';
import { useConversation, type UseConversation } from './construir/use-conversation.js';
import { useDesigns, type UseDesigns } from './construir/use-designs.js';
import { useProjectShellContext } from './ProjectShell.js';

const KINDS: readonly { value: ConstruirDocumentKind; label: string }[] = [
  { value: 'BC', label: 'Caso de negocio' },
  { value: 'PRD', label: 'PRD' },
];

function NoPermission({ documentsPath }: { readonly documentsPath: string }): ReactElement {
  const navigate = useNavigate();
  return (
    <div className={styles.blocked}>
      <h1 className={styles.blockedTitle}>No podés construir en este proyecto</h1>
      <p className={styles.lead}>Para construir conversando necesitás permiso de edición y de uso del agente. Pedíselos a un admin del proyecto. No se creó nada.</p>
      <Button variant="primary" onClick={() => void navigate(documentsPath)}>
        Ver documentos
      </Button>
    </div>
  );
}

interface EntryProps {
  readonly kind: ConstruirDocumentKind | null;
  readonly onKind: (kind: ConstruirDocumentKind | null) => void;
  readonly onSend: (text: string) => void;
  /** The earlier conversations, below what starts a new one. */
  readonly earlier: ReactElement;
}

function Entry({ kind, onKind, onSend, earlier }: EntryProps): ReactElement {
  return (
    <div className={styles.entry}>
      <h1 className={styles.entryTitle}>¿Qué querés construir o diseñar?</h1>
      <p className={styles.lead}>Con o sin documento, contalo como lo dirías. El agente propone si es un caso de negocio, un PRD o un diseño, pregunta lo que falta y lo escribe a la vista.</p>
      <ChatComposer onSend={onSend} rows={4} placeholder="Contá qué problema querés resolver o qué querés diseñar" />
      <ToggleChips label="Qué querés armar (opcional)" options={KINDS} value={kind} onChange={onKind} />
      {earlier}
    </div>
  );
}

const MOBILE_QUERY = '(max-width: 767px)';

interface WorkspaceProps {
  readonly conversation: UseConversation;
  readonly onNew: () => void;
}

function ConversationHeader({ conversation, onNew }: WorkspaceProps): ReactElement {
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>{conversation.conversation?.title ?? 'Conversación'}</h1>
      <Button variant="ghost" onClick={onNew}>
        Nueva conversación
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
}

/** The design jobs, in the thread where they were asked for. */
function DesignJobs({ designs, onOpen }: { readonly designs: UseDesigns; readonly onOpen: (designId: string) => void }): ReactElement {
  const actions = { onCancel: designs.cancel, onRetry: designs.retry, onDismiss: designs.dismiss, onOpen };
  return (
    <>
      {designs.disabledReason !== null ? <JobStatus title="" job={null} disabledReason={designs.disabledReason} {...actions} /> : null}
      {designs.jobs.map((job) => (
        <JobStatus key={job.id} title={designs.designs.find((design) => design.id === job.designId)?.title ?? 'Diseño'} job={job} {...actions} />
      ))}
    </>
  );
}

function Chat({ conversation, designs, studio, context, onRemoveContext, section, onSection, onOpenDesign, focusRequest }: ChatProps): ReactElement {
  const { state, send, answer, stop, undo, undoing, undoError } = conversation;
  const quotaSpent = isQuotaExhausted(state.error);
  const placeholder = quotaSpent ? 'Sin cupo hasta mañana' : state.busy ? 'Esperá a que termine, o detenelo' : 'Contá qué cambiar o preguntá algo';

  return (
    <section aria-label="Conversación con el agente" className={styles.chat}>
      <ChatThread
        items={state.items}
        busy={state.busy}
        elapsedMs={state.elapsedMs}
        reasoningChars={state.reasoningChars}
        finishReason={state.finishReason}
        error={state.error}
        onContinue={() => send('Seguí desde donde quedaste.', null)}
      >
        {state.plan ? <TaskPlan plan={state.plan} stopped={state.finishReason === 'aborted'} /> : null}
        <AgentChanges edits={state.edits} onUndo={undo} error={undoError} disabled={state.busy || undoing} />
        {state.card ? <QuestionCard card={state.card} onAnswer={answer} disabled={state.busy} /> : null}
        <DesignJobs designs={designs} onOpen={onOpenDesign} />
        <SystemActions studio={studio} />
      </ChatThread>
      {/* Mounting mid-turn means the person just sent from the empty screen: the focus follows them here. */}
      <ChatComposer
        autoFocus={state.busy}
        focusRequest={focusRequest}
        onSend={(text) => {
          send(context ? `${text}${contextSuffix(context)}` : text, null, section, context ? contextTarget(context) : undefined);
          onSection(null);
        }}
        busy={state.busy}
        onStop={stop}
        disabled={quotaSpent}
        placeholder={placeholder}
        context={
          context
            ? { label: contextLabel(context), onRemove: onRemoveContext }
            : section === null
              ? null
              : { label: `Sección: ${section}`, onRemove: () => onSection(null) }
        }
        reserved={context ? contextSuffix(context).length : 0}
      />
    </section>
  );
}

function Workspace({ conversation, onNew }: WorkspaceProps): ReactElement {
  const { orgSlug, projectSlug, project, subject } = useProjectShellContext();
  const { state, revision, undo, undoing, undoError } = conversation;
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [view, setView] = useState('chat');
  // What a restored conversation already had written is not news.
  const [seenEdits, setSeenEdits] = useState(state.edits.length);
  const unseen = view === 'document' ? 0 : state.edits.length - seenEdits;

  useEffect(() => {
    if (view === 'document') setSeenEdits(state.edits.length);
  }, [view, state.edits.length]);

  const designs = useDesigns(orgSlug, projectSlug, conversation.conversationId, revision);
  const studio = useSystemStudio(orgSlug, projectSlug, subject);
  const [activeTab, setActiveTab] = useState(DOCUMENT_TAB);
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const [contextRemoved, setContextRemoved] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const chosen = activeTab === DESIGN_TAB ? designs.designs.find((design) => design.id === selection?.designId) : undefined;
  const context: DesignContext | null = chosen && !contextRemoved ? { designId: chosen.id, title: chosen.title, path: selection!.path, element: selection!.element } : null;
  /** The design the person asked to see from its finished job; `at` tells one request from the next. */
  const [openRequest, setOpenRequest] = useState<{ designId: string; at: number } | null>(null);
  const designsSeen = useRef(false);
  /** Set while the conversation is known to have no design: the first one then arrives in front of the person. */
  const hadNone = useRef(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [expanded, setExpanded] = useState(false);

  // The first design to appear is shown: the person asked for it and is waiting to see it.
  useEffect(() => {
    if (designs.available && designs.designs.length === 0) hadNone.current = true;
    if (designsSeen.current || designs.designs.length === 0) return;
    designsSeen.current = true;
    // It was asked for in the chat, and the card that asked has just gone: the keyboard stays there.
    if (hadNone.current && !isMobile) setFocusRequest((n) => n + 1);
    setActiveTab(DESIGN_TAB);
    setSection(null);
  }, [designs.available, designs.designs.length]);

  // A card about a design system is answered in the chat; what it leaves behind is seen in the canvas.
  useEffect(() => {
    if (!studio.request) return;
    setView('chat');
    setExpanded(false);
  }, [studio.requestId]);

  useEffect(() => {
    if (studio.canvasRequest === 0) return;
    setActiveTab(SYSTEM_TAB);
    setView('document');
  }, [studio.canvasRequest]);

  function changeTab(tab: string): void {
    setActiveTab(tab);
    setContextRemoved(false);
    // A message is about one thing: moving to a design leaves the document section behind.
    if (tab !== DOCUMENT_TAB) setSection(null);
  }

  function select(selected: BoardSelection | null): void {
    setSelection(selected);
    setContextRemoved(false);
  }

  function useAsContext(title: string): void {
    setSection(title);
    setView('chat');
  }

  function openDesign(designId: string): void {
    changeTab(DESIGN_TAB);
    setOpenRequest((last) => ({ designId, at: (last?.at ?? 0) + 1 }));
    setView('document');
  }

  const header = <ConversationHeader conversation={conversation} onNew={onNew} />;
  const chat = (
    <Chat
      conversation={conversation}
      designs={designs}
      studio={studio}
      context={context}
      onRemoveContext={() => setContextRemoved(true)}
      section={section}
      onSection={setSection}
      onOpenDesign={openDesign}
      focusRequest={focusRequest}
    />
  );
  const pane = (
    <DocumentPane
      orgSlug={orgSlug}
      projectSlug={projectSlug}
      projectId={project.id}
      subject={subject}
      documentRef={conversation.conversation?.docId ?? state.requirements?.docId ?? state.edits.at(-1)?.docId ?? null}
      requirements={state.requirements}
      revision={revision}
      conversationId={conversation.conversationId}
      onJustify={conversation.justify}
      onUseAsContext={useAsContext}
      changes={{ edits: state.edits, onUndo: undo, error: undoError, disabled: state.busy || undoing }}
    />
  );
  const canvas = designs.available ? (
    <CanvasTabs orgSlug={orgSlug} projectSlug={projectSlug} document={pane} designs={designs} studio={studio} activeTab={activeTab} onTab={changeTab} selection={selection} onSelection={select} openRequest={openRequest} expanded={expanded} onExpanded={isMobile ? undefined : setExpanded} />
  ) : (
    <>
      {designs.error !== null ? (
        <p role="status" className={styles.designError}>
          No pudimos cargar los diseños: {designs.error}{' '}
          <Button size="sm" variant="ghost" onClick={designs.reload}>
            Volver a cargar
          </Button>
        </p>
      ) : null}
      {pane}
    </>
  );
  const hasDesigns = designs.designs.length > 0;
  const canvasName = hasDesigns ? 'Lienzo' : 'Documento';

  if (!isMobile) {
    return (
      <div className={styles.workspace}>
        <div className={styles.column} hidden={expanded}>
          {header}
          {chat}
        </div>
        <aside aria-label={hasDesigns ? 'Lienzo' : 'Documento vivo'} className={[styles.document, hasDesigns ? styles.wide : null, expanded ? styles.expanded : null].filter(Boolean).join(' ')}>
          {canvas}
        </aside>
      </div>
    );
  }

  return (
    <div className={`${styles.workspace} ${styles.stacked}`}>
      {header}
      <Tabs
        ariaLabel="Vista"
        idPrefix="construir"
        activeId={view}
        onChange={setView}
        classNames={{ wrapper: styles.views, tablist: styles.tablist, tab: (selected) => (selected ? styles.tabSelected! : styles.tab!), panel: styles.panel }}
        tabs={[
          // Both stay mounted: switching views must not drop the turn or the live document.
          { id: 'chat', label: 'Conversación', panel: chat, keepMounted: true },
          {
            id: 'document',
            label: unseen > 0 ? `${canvasName} (${unseen} ${unseen === 1 ? 'cambio' : 'cambios'})` : canvasName,
            panel: canvas,
            keepMounted: true,
          },
        ]}
      />
    </div>
  );
}

export function Construir(): ReactElement {
  const { orgSlug, projectSlug, subject } = useProjectShellContext();
  useDocumentTitle('Construir');
  const [params, setParams] = useSearchParams();
  const preselected = construirDocumentKindSchema.safeParse(params.get('tipo'));
  const [kind, setKind] = useState<ConstruirDocumentKind | null>(preselected.success ? preselected.data : null);
  const allowed = can(subject, 'use_agent') && can(subject, 'edit_document');
  const conversation = useConversation(orgSlug, projectSlug, allowed ? params.get('conversacion') : null);
  const { conversationId, state, restoring } = conversation;

  useEffect(() => {
    if (conversationId) setParams({ conversacion: conversationId }, { replace: true });
  }, [conversationId, setParams]);

  if (!allowed) {
    return <NoPermission documentsPath={`${projectBasePath(orgSlug, projectSlug)}/documents`} />;
  }

  function startOver(): void {
    conversation.reset();
    setKind(null);
    setParams({}, { replace: true });
  }

  if (restoring) return <Skeleton rows={6} />;
  if (conversation.restoreError) {
    return (
      <div className={styles.entry}>
        <ErrorState title="No pudimos abrir la conversación" body={conversation.restoreError} onRetry={conversation.retryRestore} />
        <Button onClick={startOver}>Nueva conversación</Button>
      </div>
    );
  }
  if (state.items.length === 0 && state.card === null && !conversation.conversation?.documentId) {
    const earlier = <RecentConversations orgSlug={orgSlug} projectSlug={projectSlug} onOpen={(id) => setParams({ conversacion: id })} />;
    return <Entry kind={kind} onKind={setKind} onSend={(text) => conversation.send(text, kind)} earlier={earlier} />;
  }

  return <Workspace conversation={conversation} onNew={startOver} />;
}
