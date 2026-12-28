/**
 * The person's click on a confirmation card (ADR-012 D2): the only thing that creates a document or a
 * feedback from a conversation, with their permissions and by the same path as every other surface.
 */
import { can, type ConstruirCard, type ConstruirEvent } from '@prdm/contracts';
import { submitFeedback, type FieldValue, type Neo4jGraphDatabase } from '@prdm/core';
import type { AgentConversationRecord } from '@prdm/db';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { ConstruirAccess } from '../../api/construir-access.js';
import { userAgentOf } from '../../api/projects.js';
import { createAndSubmitDocument } from '../../documents/create-and-submit.js';
import { requireNeo4j, resolvePgProjectEngine } from '../../engine/resolve-pg-project-engine.js';
import { ConflictError, ForbiddenError } from '../../errors.js';
import { safeErrorFields } from '../safe-error.js';
import { AgentToolError } from '../tools/context.js';
import { assertDraftAllowed } from './draft-rules.js';
import { checkRequirements } from './requirements.js';

type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm' }>;

export interface CardEffect {
  userMessage: string;
  openingEvents?: ConstruirEvent[];
  /** What the answered card said, when the answer adds a reading of it (see `card-answer.ts`). */
  answeredCard?: unknown;
}

/** Creates what the card asked for; what it returns does the rest. Only a failure of the creation itself
 * may give the card back. */
export type CardCreation = () => Promise<() => Promise<CardEffect>>;

export interface ConfirmContext {
  pool: Pool;
  neo4j?: Neo4jGraphDatabase;
  access: ConstruirAccess;
  conversation: AgentConversationRecord;
  req: FastifyRequest;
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
  const fields: Record<string, FieldValue> | undefined = card.initiativeId ? { justified_by: [card.initiativeId] } : undefined;
  const { document } = await createAndSubmitDocument({ documents: access.documents }, { kind: card.documentKind, title: card.title, createdBy: access.userId, submitForReview: false, fields });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'document.created', document.docId, { kind: document.kind, via: 'construir' }));
    if (!(await access.tenantDb.agent.conversations.attachDocument(conversation.id, document.id))) {
      throw new ConflictError(`${document.docId} was created but could not be attached to this conversation`);
    }
    const scope = { pool: context.pool, neo4j: requireNeo4j(context.neo4j), orgId: access.org.id, project: access.project };
    // Tells the client which document the conversation now has, and what it still needs.
    const requirements = await bestEffort(context, 'requirements', () => checkRequirements(scope, document.docId));
    const openingEvents: ConstruirEvent[] = requirements ? [{ type: 'requirements', requirements }] : [];
    return { openingEvents, userMessage: `Confirmé: se creó el borrador ${document.docId} (${card.documentKind}).` };
  };
}

async function createFeedback(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'create_feedback' }>): ReturnType<CardCreation> {
  const { access } = context;
  const engine = resolvePgProjectEngine(context.pool, requireNeo4j(context.neo4j), access.org.id, access.project);
  const result = await submitFeedback(engine, { text: card.body, title: card.title, source: 'construir' });
  return async () => {
    await bestEffort(context, 'audit', () => audit(context, 'feedback.submitted', result.id, { reason: result.reason, linkedTo: result.linkedTo, via: 'construir' }));
    return { userMessage: `Confirmé: quedó registrado ${result.id}.` };
  };
}

/** Checks what can be checked before the card is claimed; what it returns does the work afterwards. */
export async function resolveConfirmation(context: ConfirmContext, card: ConfirmCard, confirmed: boolean): Promise<CardCreation> {
  if (!confirmed) return async () => async () => ({ userMessage: 'No, no lo crees.' });
  if (card.action === 'create_feedback') {
    if (!can(context.access.subject, 'submit_feedback')) throw new ForbiddenError();
    return () => createFeedback(context, card);
  }
  const scope = { pool: context.pool, neo4j: requireNeo4j(context.neo4j), orgId: context.access.org.id, project: context.access.project };
  try {
    await assertDraftAllowed(scope, card, context.conversation.documentId !== null);
  } catch (error) {
    if (error instanceof AgentToolError) throw new ConflictError(error.message);
    throw error;
  }
  return () => createDraft(context, card);
}
