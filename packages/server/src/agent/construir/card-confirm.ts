/**
 * The person's click on a confirmation card (ADR-012 D2): the only thing that creates a document or a
 * feedback from a conversation, with their permissions and by the same path as every other surface.
 */
import { randomUUID } from 'node:crypto';
import { can, construirTitleSchema, type ConstruirCard, type ConstruirEvent } from '@prdm/contracts';
import { submitFeedback, type GraphDatabase } from '@prdm/core';
import type { AgentConversationRecord } from '@prdm/db';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { ConstruirAccess } from '../../api/construir-access.js';
import { userAgentOf } from '../../api/projects.js';
import { createAndSubmitDocument } from '../../documents/create-and-submit.js';
import { requireGraphDb, resolvePgProjectEngine } from '../../engine/resolve-pg-project-engine.js';
import type { ServerEnv } from '../../env.js';
import { ConflictError, ForbiddenError } from '../../errors.js';
import { enqueueDesignJob, enqueueNewDesignJob } from '../../jobs/design-jobs.js';
import { sendCommentsToDesigner } from '../../design/send-comments.js';
import { copyDesign } from '../../design/copy.js';
import { chooseVariant, createVariants, discardVariants } from '../../design/variants.js';
import { safeErrorFields } from '../safe-error.js';
import { AgentToolError } from '../tools/context.js';
import { assertDraftAllowed, draftContent } from './draft-rules.js';
import { checkRequirements } from './requirements.js';

// Design system cards, and those that export and import, have their own modules.
type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm'; action: 'create_draft' | 'create_feedback' | 'generate_design' | 'generate_variants' | 'choose_variant' | 'send_comments' | 'save_preference' | 'forget_preference' | 'duplicate_design' }>;

export interface CardEffect {
  userMessage: string;
  openingEvents?: ConstruirEvent[];
  /** What the answered card said, when the answer adds a reading of it (see `card-answer.ts`). */
  answeredCard?: unknown;
  /** WO-1111: a question for the server to research before the turn. */
  research?: string;
  /** SDD-155: the next card of the same errand, which the turn only has to talk about. */
  card?: ConstruirCard;
}

/** Creates what the card asked for; what it returns does the rest. Only a failure of the creation itself
 * may give the card back. */
export type CardCreation = () => Promise<() => Promise<CardEffect>>;

export interface ConfirmContext {
  pool: Pool;
  graphDb?: GraphDatabase;
  access: ConstruirAccess;
  conversation: AgentConversationRecord;
  req: FastifyRequest;
  env: Pick<ServerEnv, 'designJobs' | 'agentQuotas'>;
}

function audit(context: ConfirmContext, action: string, target: string, metadata: Record<string, unknown>): Promise<unknown> {
  const { access, req } = context;
  return access.tenantDb.auditLog.record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action, target, metadata, ip: req.ip, userAgent: userAgentOf(req) });
}

/** For what follows a creation that already happened: it is logged, never fatal. */
async function bestEffort<T>(context: ConfirmContext, step: string, run: () => Promise<T>): Promise<T | undefined> {
  return run().catch((error: unknown) => {
    context.req.log.warn({ step, ...safeErrorFields(error) }, 'a step after confirming a card failed');
    return undefined;
  });
}

async function createDraft(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'create_draft' }>): ReturnType<CardCreation> {
  const { access, conversation } = context;
  const { document } = await createAndSubmitDocument({ documents: access.documents }, { kind: card.documentKind, title: card.title, createdBy: access.userId, submitForReview: false, ...draftContent(card) });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'document.created', document.docId, { kind: document.kind, via: 'construir' }));
    if (!(await access.tenantDb.agent.conversations.attachDocument(conversation.id, document.id))) {
      throw new ConflictError(`${document.docId} was created but could not be attached to this conversation`);
    }
    // What was designed before there was a draft illustrates it too (SDD-168 D7).
    await bestEffort(context, 'designs', () => access.tenantDb.designs.adoptConversationDesigns({ projectId: access.project.id, conversationId: conversation.id, documentId: document.id }));
    const scope = { pool: context.pool, graphDb: requireGraphDb(context.graphDb), orgId: access.org.id, project: access.project };
    // Tells the client which document the conversation now has, and what it still needs.
    const requirements = await bestEffort(context, 'requirements', () => checkRequirements(scope, document.docId));
    const openingEvents: ConstruirEvent[] = requirements ? [{ type: 'requirements', requirements }] : [];
    const parents = [card.initiativeId, card.prdId, ...(card.architects ?? [])].filter(Boolean);
    const from = parents.length > 0 ? `, que cuelga de ${parents.join(' y ')}` : '';
    const research = `¿Qué hay en este proyecto que sustente, acote o contradiga el ${card.documentKind} «${card.title}»${from}?`;
    return { openingEvents, research, userMessage: `Confirmé: se creó el borrador ${document.docId} (${card.documentKind}).` };
  };
}

async function createFeedback(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'create_feedback' }>): ReturnType<CardCreation> {
  const { access } = context;
  const engine = resolvePgProjectEngine(context.pool, requireGraphDb(context.graphDb), access.org.id, access.project);
  const result = await submitFeedback(engine, { text: card.body, title: card.title, source: 'construir' });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'feedback.submitted', result.id, { reason: result.reason, linkedTo: result.linkedTo, via: 'construir' }));
    return { userMessage: `Confirmé: quedó registrado ${result.id}.` };
  };
}

/** The design of this conversation, or nothing: a card cannot reach another one's. */
async function ownDesign({ access, conversation }: ConfirmContext, designId: string) {
  const design = await access.tenantDb.designs.findById(designId);
  return design && design.projectId === access.project.id && design.conversationId === conversation.id ? design : null;
}

async function createDesignJob(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'generate_design' }>): ReturnType<CardCreation> {
  const { pool, env, access, conversation } = context;
  const existing = card.designId ? await ownDesign(context, card.designId) : null;
  if (card.designId && !existing) throw new ConflictError('that design is no longer part of this conversation');
  const request = { brief: card.brief, ...(existing ? { change: true, baseRevision: existing.revision } : {}) };
  let design = existing;
  if (design) {
    await enqueueDesignJob(pool, env, access.org.id, { designId: design.id, request, requestedBy: access.userId });
  } else {
    design = await enqueueNewDesignJob(
      pool,
      env,
      access.org.id,
      {
        projectId: access.project.id,
        conversationId: conversation.id,
        documentId: conversation.documentId,
        sectionAnchor: conversation.documentId ? card.sectionAnchor : null,
        title: card.title,
        kind: card.designKind,
        createdBy: access.userId,
      },
      { request, requestedBy: access.userId },
    );
  }
  const { id, kind } = design;
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'design.requested', id, { kind, via: 'construir' }));
    return { userMessage: `Confirmé: se encoló el diseño ${id}.` };
  };
}

async function sendComments(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'send_comments' }>): ReturnType<CardCreation> {
  const { pool, env, access } = context;
  if (!(await ownDesign(context, card.designId))) throw new ConflictError('that design is no longer part of this conversation');
  const job = await sendCommentsToDesigner(pool, env, access.org.id, { designId: card.designId, commentIds: card.commentIds, requestedBy: access.userId });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'design.requested', card.designId, { comments: card.commentIds.length, via: 'construir' }));
    return { userMessage: `Confirmé: se encoló el envío de los comentarios ${job.id}.` };
  };
}

async function savePreference(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'save_preference' }>, text: string): ReturnType<CardCreation> {
  const { access } = context;
  const preference = await access.tenantDb.preferences.add({ projectId: access.project.id, text, createdBy: access.userId }).catch((error: unknown) => {
    // The one refusal a person can act on: the project keeps only so many.
    if (error instanceof Error && error.message.startsWith('a project keeps at most')) throw new ConflictError('El proyecto ya guarda el máximo de preferencias: borrá alguna primero.');
    throw error;
  });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'preference.saved', preference.id, { via: 'construir' }));
    // The model is told what was saved, not what it had proposed.
    return { userMessage: 'Confirmé: se guardó la preferencia.', answeredCard: { ...card, text } };
  };
}

async function forgetPreference(context: ConfirmContext, preferenceId: string): ReturnType<CardCreation> {
  const { access } = context;
  if (!(await access.tenantDb.preferences.remove(access.project.id, preferenceId))) throw new ConflictError('that preference is no longer saved');
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'preference.deleted', preferenceId, { via: 'construir' }));
    return { userMessage: 'Confirmé: se borró la preferencia.' };
  };
}

async function duplicateDesign(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'duplicate_design' }>, name: string | undefined): ReturnType<CardCreation> {
  const { pool, access, conversation } = context;
  const source = await ownDesign(context, card.designId);
  if (!source) throw new ConflictError('Ese diseño ya no es parte de esta conversación.');
  const title = construirTitleSchema.safeParse(name?.trim() || card.title);
  if (!title.success) throw new ConflictError('Ese nombre no sirve: una línea de hasta 200 caracteres.');
  const copy = await copyDesign(pool, access, conversation.id, source, { version: card.version, title: title.data });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'design.duplicated', copy.id, { from: source.id, version: card.version, via: 'construir' }));
    const made: ConstruirEvent = { type: 'design_copy', designId: copy.id, title: title.data, sourceTitle: card.sourceTitle, version: card.version };
    return { openingEvents: [made], userMessage: `Confirmé: se creó la copia ${copy.id}.` };
  };
}

const variantScope = ({ pool, env, access, conversation }: ConfirmContext) => ({ pool, env, access, conversation });

async function generateVariants(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'generate_variants' }>): ReturnType<CardCreation> {
  const made = await createVariants(variantScope(context), card);
  return async () => {
    for (const { designId } of made) await bestEffort(context, 'audit', () => audit(context, 'design.requested', designId, { kind: card.designKind, via: 'construir' }));
    const next: ConstruirCard = { id: randomUUID(), kind: 'confirm', action: 'choose_variant', title: made.title, variants: [...made], ...(card.designId ? { baseDesignId: card.designId } : {}) };
    return { userMessage: `Confirmé: se encolaron las variantes ${made.map((variant) => variant.designId).join(', ')}.`, card: next };
  };
}

async function keepVariant(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'choose_variant' }>, variant: string | undefined): ReturnType<CardCreation> {
  const kept = await chooseVariant(variantScope(context), card, variant);
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'design.variant_chosen', kept.designId, { variant: kept.letter, via: 'construir' }));
    return { userMessage: `Confirmé: quedó la variante ${kept.letter} en el diseño ${kept.designId}.` };
  };
}

/** Checks what can be checked before the card is claimed; what it returns does the work afterwards. */
export async function resolveConfirmation(context: ConfirmContext, card: ConfirmCard, confirmed: boolean, text?: string, variant?: string, name?: string): Promise<CardCreation> {
  if (card.action === 'choose_variant') {
    if (!can(context.access.subject, 'edit_document')) throw new ForbiddenError();
    if (confirmed) return () => keepVariant(context, card, variant);
    return async () => {
      await discardVariants(variantScope(context), card);
      return async () => ({ userMessage: 'Descarté las variantes.' });
    };
  }
  if (!confirmed) return async () => async () => ({ userMessage: 'No, no lo crees.' });
  if (card.action === 'create_feedback') {
    if (!can(context.access.subject, 'submit_feedback')) throw new ForbiddenError();
    return () => createFeedback(context, card);
  }
  if (card.action === 'generate_design') return () => createDesignJob(context, card);
  if (card.action === 'generate_variants') {
    if (!can(context.access.subject, 'edit_document')) throw new ForbiddenError();
    return () => generateVariants(context, card);
  }
  if (card.action === 'duplicate_design') {
    if (!can(context.access.subject, 'edit_document')) throw new ForbiddenError();
    return () => duplicateDesign(context, card, name);
  }
  if (card.action === 'save_preference') return () => savePreference(context, card, text ?? card.text);
  if (card.action === 'forget_preference') return () => forgetPreference(context, card.preferenceId);
  if (card.action === 'send_comments') {
    if (!can(context.access.subject, 'use_agent') || !can(context.access.subject, 'edit_document')) throw new ForbiddenError();
    return () => sendComments(context, card);
  }
  const scope = { pool: context.pool, graphDb: requireGraphDb(context.graphDb), orgId: context.access.org.id, project: context.access.project };
  try {
    await assertDraftAllowed(scope, card, context.conversation.documentId !== null);
  } catch (error) {
    if (error instanceof AgentToolError) throw new ConflictError(error.message);
    throw error;
  }
  return () => createDraft(context, card);
}
