/**
 * The person's click on a confirmation card (ADR-012 D2): the only thing that creates a document or a
 * feedback from a conversation, with their permissions and by the same path as every other surface.
 */
import { type ConstruirCard, type ConstruirEvent } from '@prdm/contracts';
import { type FieldValue, type Neo4jGraphDatabase } from '@prdm/core';
import type { AgentConversationRecord } from '@prdm/db';
import { escapeFenceChars } from '@prdm/mcp/lib';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { ConstruirAccess } from '../../api/construir-access.js';
import { userAgentOf } from '../../api/projects.js';
import { createAndSubmitDocument } from '../../documents/create-and-submit.js';
import { requireNeo4j } from '../../engine/resolve-pg-project-engine.js';
import { ConflictError, ValidationError } from '../../errors.js';
import { AgentToolError } from '../tools/context.js';
import { assertDraftAllowed } from './draft-rules.js';

type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm' }>;

export interface CardEffect {
  userMessage: string;
  openingEvents?: ConstruirEvent[];
}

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

async function createDraft(context: ConfirmContext, card: Extract<ConfirmCard, { action: 'create_draft' }>): Promise<CardEffect> {
  const { access, conversation } = context;
  const fields: Record<string, FieldValue> | undefined = card.initiativeId ? { justified_by: [card.initiativeId] } : undefined;
  const { document } = await createAndSubmitDocument({ documents: access.documents }, { kind: card.documentKind, title: card.title, createdBy: access.userId, submitForReview: false, fields });
  await audit(context, 'document.created', document.docId, { kind: document.kind, via: 'construir' });
  await access.tenantDb.agent.conversations.attachDocument(conversation.id, document.id);
  return { userMessage: `Confirmé: se creó el borrador ${document.docId} (${card.documentKind}) «${escapeFenceChars(card.title)}».` };
}

/** Checks what can be checked before the card is claimed; what it returns does the work afterwards. */
export async function resolveConfirmation(context: ConfirmContext, card: ConfirmCard, confirmed: boolean): Promise<() => Promise<CardEffect>> {
  if (!confirmed) return async () => ({ userMessage: 'No, no lo crees.' });
  if (card.action !== 'create_draft') throw new ValidationError('that confirmation is not available');
  const scope = { pool: context.pool, neo4j: requireNeo4j(context.neo4j), orgId: context.access.org.id, project: context.access.project };
  try {
    await assertDraftAllowed(scope, card, context.conversation.documentId !== null);
  } catch (error) {
    if (error instanceof AgentToolError) throw new ConflictError(error.message);
    throw error;
  }
  return () => createDraft(context, card);
}
