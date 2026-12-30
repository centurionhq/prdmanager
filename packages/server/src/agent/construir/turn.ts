/**
 * What one turn of a Construir conversation is made of (SDD-140): its prompt, its tools and the context
 * those run in. The SSE mechanics are `../run-turn.ts`'s.
 */
import type { ConstruirCard, ConstruirDocumentKind, ConstruirEvent, ConstruirTarget } from '@prdm/contracts';
import type { GraphDatabase } from '@prdm/core';
import type { AgentConversationRecord, DesignRecord, DesignsRepository } from '@prdm/db';
import type { CollabDocuments } from '../../collab/collab-documents.js';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import type { ConstruirAccess } from '../../api/construir-access.js';
import { lookUpSystem } from '../../design/find-system.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { NotFoundError } from '../../errors.js';
import { requireGraphDb } from '../../engine/resolve-pg-project-engine.js';
import type { ServerEnv } from '../../env.js';
import { CONSTRUIR_RULES } from '../construir-prompt.js';
import { composePrompt } from '../prompt/compose.js';
import type { PreparedTurn } from '../run-turn.js';
import type { ProjectScope } from './initiatives.js';
import { checkRequirements } from './requirements.js';
import { evidenceNote, reviewNote } from './subturns.js';
import { designProgressEvent, designProgressStatus } from './design-events.js';
import { resolveDesignScope } from './design-scope.js';
import type { Exchange } from './exchange-card.js';
import { resolveTurnElement } from './element-target.js';
import { askUserTool } from '../tools/ask-user.js';
import { checkRequirementsTool } from '../tools/check-requirements.js';
import { createDeckTools } from '../tools/deck-slides.js';
import { DESIGN_SOURCE_READ_TOOLS } from '../tools/design-files.js';
import { createDesignDeliveryTools } from '../tools/design-delivery.js';
import { createShowLayersTool } from '../tools/design-layers.js';
import { createEditDesignSourceTool } from '../tools/edit-design-source.js';
import { createDesignTokenTools } from '../tools/design-tokens.js';
import { createEditDesignElementTool } from '../tools/edit-design-element.js';
import { createEditDraftTool } from '../tools/edit-draft.js';
import { editDesignSystemTool } from '../tools/edit-design-system.js';
import { findDesignSystemsTool } from '../tools/find-design-systems.js';
import { proposeDesignSystemTool } from '../tools/propose-design-system.js';
import { showDesignSystemTool } from '../tools/show-design-system.js';
import { listDataSourcesTool, type DataSources } from '../tools/list-data-sources.js';
import { listApprovedInitiativesTool } from '../tools/list-approved-initiatives.js';
import { proposeDesignTool } from '../tools/propose-design.js';
import { proposeVariantChoiceTool, proposeVariantsTool } from '../tools/propose-variants.js';
import { proposeDraftTool } from '../tools/propose-draft.js';
import { proposeDuplicateTool } from '../tools/propose-duplicate.js';
import { DESIGN_COMMENT_TOOLS } from '../tools/design-comments.js';
import { showDesignVersionTool } from '../tools/design-versions.js';
import { openSketchTool } from '../tools/open-sketch.js';
import { proposeExportTool } from '../tools/propose-export.js';
import { proposeImportTool } from '../tools/propose-import.js';
import { proposeOwnContentTool } from '../tools/propose-own-content.js';
import { proposeFeedbackTool } from '../tools/propose-feedback.js';
import { proposeForgetPreferenceTool, proposePreferenceTool } from '../tools/propose-preference.js';
import { readDesignElementTool } from '../tools/read-design-element.js';
import { readAttachmentTool } from '../tools/read-attachment.js';
import { searchEvidenceTool } from '../tools/search-evidence.js';
import { setPlanTool } from '../tools/set-plan.js';
import { READ_ONLY_AGENT_TOOLS, type AgentTool, type AgentToolContext } from '../tools/index.js';
import { parseDocument } from '@prdm/core';
import { approvedScreensFor, type DesignSourceScope } from '../../design/context-source.js';

export interface ConstruirTurnDeps {
  pool: Pool;
  graphDb?: GraphDatabase;
  collab: CollabDocuments;
  env: Pick<ServerEnv, 'documentReview'>;
  catalog: DesignSystemCatalog;
  /** SDD-155: without it the conversation neither exports nor imports. */
  exchange?: Exchange;
  /** SDD-156: without it the conversation knows of no data to build a live board on. */
  dataSources?: DataSources;
}

export interface ConstruirTurnInput {
  access: ConstruirAccess;
  conversation: AgentConversationRecord;
  userMessage: string;
  preferredKind?: ConstruirDocumentKind;
  /** The document section the person pointed at, as its title. */
  section?: string;
  /** What the person had selected on the canvas; checked against the conversation before anything else. */
  target?: ConstruirTarget;
  /** The design system the person has open, checked against the project like a target. */
  designSystemId?: string;
  files?: readonly string[];
  usageDate: string;
  openingEvents?: ConstruirEvent[];
  /** A card the server opens with this turn (an import's preview); the model only says something about it. */
  card?: ConstruirCard;
  /** The card this turn answers, when it comes from one: the model's own words, so fenced as data. */
  answeredCard?: unknown;
  /** Set on the turn that created the draft (see `card-confirm.ts`). */
  research?: string;
  log: FastifyBaseLogger;
}

const CONSTRUIR_TOOLS: readonly AgentTool[] = [...READ_ONLY_AGENT_TOOLS, setPlanTool, askUserTool, proposeDraftTool, listApprovedInitiativesTool, searchEvidenceTool, proposeFeedbackTool, proposeDesignTool, proposeVariantsTool, proposeVariantChoiceTool, checkRequirementsTool, readAttachmentTool, proposePreferenceTool, proposeForgetPreferenceTool];

/** `edit_draft` writes through the live collaboration server, and the design system tools read what the server
 * ships: both are built with them. */
export function construirTools(collab: CollabDocuments, catalog: DesignSystemCatalog, exchange?: Exchange, orgSlug = '', dataSources?: DataSources): readonly AgentTool[] {
  return [
    ...CONSTRUIR_TOOLS,
    ...(dataSources ? [listDataSourcesTool(dataSources)] : []),
    openSketchTool,
    proposeOwnContentTool,
    proposeDuplicateTool,
    ...(exchange ? [proposeExportTool(exchange.exporter), proposeImportTool(exchange.importer, orgSlug)] : []),
    createEditDraftTool(collab),
    findDesignSystemsTool(catalog),
    showDesignSystemTool(catalog),
    proposeDesignSystemTool(catalog, exchange && { importer: exchange.importer, orgSlug }),
    editDesignSystemTool(catalog),
  ];
}

const TITLE_MAX_LENGTH = 80;

/** The list of conversations needs a name for each: the first thing the person said. */
function titleFrom(message: string): string {
  // Control characters (a tab, the `\r` of a CRLF) are not allowed in a title.
  const line = (message.trim().split('\n')[0] ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  return line.slice(0, TITLE_MAX_LENGTH) || 'Sin título';
}

/** What the chat is told of a design: with what a person locked, which no change it proposes can touch. */
async function designContext(designs: DesignsRepository, { id, title, kind, revision }: DesignRecord) {
  const locked = (await designs.listLocks(id)).map(({ path, elementId }) => ({ screen: path, elementId }));
  return { id, title, kind, revision, ...(locked.length > 0 ? { locked } : {}) };
}

/** Context, not a gate: a document that cannot be checked just travels without it. */
async function currentRequirements(scope: ProjectScope, docId: string) {
  return checkRequirements(scope, docId).catch(() => undefined);
}

/** What an SDD or ADR being written can cite: context, not a gate, as the requirements are. */
async function approvedScreens(scope: DesignSourceScope, access: ConstruirTurnInput['access'], docId: string): Promise<string | null> {
  const found = await access.documents.findByDocId(docId);
  const version = found?.latestVersion;
  if (!found || !version || (found.document.kind !== 'SDD' && found.document.kind !== 'ADR')) return null;
  const parsed = parseDocument(version.renderedMarkdown, found.document.sourcePath);
  const architects = parsed?.ok && 'architects' in parsed.doc.frontmatter ? (parsed.doc.frontmatter.architects as string[]) : [];
  return architects.length > 0 ? approvedScreensFor(scope, architects, version.renderedMarkdown) : null;
}

const cardEvent = (card: ConstruirCard): ConstruirEvent => ({ type: 'card', card });

export async function prepareConstruirTurn(deps: ConstruirTurnDeps, input: ConstruirTurnInput): Promise<PreparedTurn> {
  const { access, conversation, userMessage, preferredKind, usageDate, target } = input;
  const designs = await access.tenantDb.designs.list({ projectId: access.project.id, conversationId: conversation.id });
  const scope = resolveDesignScope(designs, target);
  if (scope.kind === 'unknown') throw new NotFoundError('no such design in this conversation');
  // A file the design does not hold is a 404 here, before the model is called (WO-1146).
  const element = target && 'elementId' in target ? await resolveTurnElement(access, conversation.id, target, userMessage) : undefined;
  const open = input.designSystemId === undefined ? undefined : await lookUpSystem(deps.catalog, access.tenantDb.designSystems, access.project.id, input.designSystemId);
  if (open === null) throw new NotFoundError('no such design system in this project');
  // A new message, typed or from the card, leaves no question pending.
  if (conversation.card) await access.tenantDb.agent.conversations.setCard(conversation.id, null);
  if (input.card) await access.tenantDb.agent.conversations.setCard(conversation.id, input.card);
  if (!conversation.title) await access.tenantDb.agent.conversations.setTitle(conversation.id, titleFrom(userMessage));

  const preferences = await access.tenantDb.preferences.list(access.project.id);
  const documentId = conversation.documentId;
  const document = documentId ? ((await access.documents.findById(documentId)) ?? undefined) : undefined;
  const queued: ConstruirEvent[] = [];
  const toolCtx: AgentToolContext = {
    pool: deps.pool,
    graphDb: requireGraphDb(deps.graphDb),
    orgId: access.org.id,
    project: access.project,
    document,
    loadDocument: async () => (documentId ? access.documents.findById(documentId) : null),
    conversationId: conversation.id,
    requestedBy: access.userId,
    loadSubject: access.loadSubject,
    ...(element ? { element } : {}),
    ...(input.files?.length ? { composerFiles: input.files } : {}),
    emit: (event) => void queued.push(event),
    log: input.log,
    ...(scope.kind === 'design' ? { design: { id: scope.designId, request: userMessage } } : {}),
  };

  const prompt = composePrompt(
    { rules: CONSTRUIR_RULES, project: { name: access.project.name, slug: access.project.slug, orgSlug: access.org.slug } },
    {
      today: usageDate,
      preferredKind,
      document: document ? { docId: document.docId, kind: document.kind, workflowState: document.workflowState, title: document.title } : null,
      requirements: document && (await currentRequirements(toolCtx, document.docId)),
      plan: conversation.plan ?? undefined,
      designs: designs.length > 0 ? await Promise.all(designs.map((design) => designContext(access.tenantDb.designs, design))) : undefined,
      designScope: scope.kind === 'design' || scope.kind === 'ambiguous' ? scope : undefined,
      selectedElement: element && { designId: element.designId, path: element.path, elementId: element.elementId, tag: element.tag, text: element.text },
      answeredCard: input.answeredCard,
      openDesignSystem: open && { id: open.id, name: open.name, source: open.source, status: open.status, version: open.version },
      attachedFiles: input.files,
      preferences: preferences.map(({ id, text }) => ({ id, text })),
      section: document && input.section,
    },
  );

  const screens = document && (await approvedScreens({ pool: deps.pool, orgId: access.org.id, projectId: access.project.id }, access, document.docId));

  // The deck the turn is about: the one selected, or the only one there is.
  const decks = designs.filter((design) => design.kind === 'deck' && design.revision > 0);
  const pointed = scope.kind === 'design' ? scope.designId : element?.designId;
  const deck = pointed ? decks.find((design) => design.id === pointed) : decks.length === 1 ? decks[0] : undefined;

  return {
    conversationId: conversation.id,
    systemPrompt: prompt.systemPrompt,
    turnContext: screens ? `${prompt.turnContext}\n\n${screens}` : prompt.turnContext,
    promptSections: prompt.sections,
    userMessage,
    tools: input.card ? [] : [
      ...construirTools(deps.collab, deps.catalog, deps.exchange, access.org.slug, deps.dataSources),
      ...(designs.length > 0 ? [...DESIGN_COMMENT_TOOLS, showDesignVersionTool, ...createDesignDeliveryTools(deps.catalog)] : []),
      ...(scope.kind === 'design' ? [...createDesignTokenTools(), ...DESIGN_SOURCE_READ_TOOLS, createEditDesignSourceTool()] : []),
      // Looking for something on the canvas: of the one design the turn is about.
      ...(scope.kind === 'design' ? [createShowLayersTool(scope.designId)] : element ? [createShowLayersTool(element.designId, element.path)] : []),
      ...(deck ? createDeckTools(deck.id) : []),
      // The person selecting an element is what authorizes changing it without a card (SDD-161 D2).
      ...(element && !input.card ? [readDesignElementTool, createEditDesignElementTool()] : []),
    ],
    toolCtx,
    openingEvents: input.card ? [...(input.openingEvents ?? []), cardEvent(input.card)] : input.openingEvents,
    closingEvents: element && ((finishReason) => (element.announced ? [designProgressEvent(element, designProgressStatus(element.outcome, finishReason))] : [])),
    drainEvents: () => queued.splice(0),
    preamble: (subTurn) => evidenceNote(subTurn, toolCtx, input.research),
    review: deps.env.documentReview
      ? async (subTurn) => (toolCtx.document ? reviewNote(subTurn, toolCtx, toolCtx.document.docId) : null)
      : undefined,
    verification: {
      checkTool: checkRequirementsTool.name,
      run: async () => {
        const current = toolCtx.document;
        if (!current) return null;
        const requirements = await checkRequirements(toolCtx, current.docId);
        toolCtx.emit?.({ type: 'requirements', requirements });
        return requirements;
      },
    },
  };
}
