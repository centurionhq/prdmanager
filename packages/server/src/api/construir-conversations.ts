/**
 * `.../projects/:project/construir/conversations` (SDD-140, WO-899): list, create, read and stream
 * Construir's conversations. They belong to a project and its owner and start with no document.
 */
import {
  construirCardSchema,
  construirPlanSchema,
  createConstruirConversationInputSchema,
  forkConstruirConversationInputSchema,
  sendConstruirMessageInputSchema,
  stopConstruirTurnInputSchema,
  type ConstruirConversation,
  type ConstruirConversationDetail,
  type ConstruirConversationList,
  type ConstruirFinishReason,
  type ConstruirMessage,
} from '@prdm/contracts';
import type { AgentConversationRecord, AgentMessageRecord } from '@prdm/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LlmToolCall } from '../agent/llm-client.js';
import { persistedDesignEdits } from '../agent/construir/design-events.js';
import { toDocumentEdits } from '../agent/construir/document-edit.js';
import { prepareConstruirTurn, type ConstruirTurnDeps } from '../agent/construir/turn.js';
import { ConflictError, NotFoundError, RateLimitedError, ValidationError } from '../errors.js';
import type { AgentRateLimiter } from '../rate-limit/agent-rate-limits.js';
import type { AgentTurnRunner } from '../agent/run-turn.js';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, turnIdOf, type ConstruirAccess, type ConstruirRouteParams, type ConversationRouteParams } from './construir-access.js';

export interface RegisterConstruirConversationRoutesOptions extends ConstruirTurnDeps {
  auth: Auth;
  env: ServerEnv;
  turnRunner: AgentTurnRunner;
  rateLimiter: AgentRateLimiter;
}

function toConversation(conversation: AgentConversationRecord, docIds: ReadonlyMap<string, string>): ConstruirConversation {
  return {
    id: conversation.id,
    title: conversation.title,
    documentId: conversation.documentId,
    docId: (conversation.documentId && docIds.get(conversation.documentId)) || null,
    forkedFromId: conversation.forkedFromId,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
  };
}

async function documentIds(access: ConstruirAccess): Promise<Map<string, string>> {
  return new Map((await access.documents.list()).map((document) => [document.id, document.docId]));
}

/** The reasoning, token counts and model stay on the server. */
function toMessage(message: AgentMessageRecord): ConstruirMessage {
  return {
    id: message.id,
    role: message.role as ConstruirMessage['role'],
    content: message.content,
    toolCalls: (message.toolCalls as LlmToolCall[] | null) ?? null,
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    toolOk: message.toolOk,
    finishReason: message.finishReason as ConstruirFinishReason | null,
    createdAt: message.createdAt.toISOString(),
  };
}

const listQuerySchema = z.strictObject({ docId: z.string().min(1).max(40).optional() });

export function registerConstruirConversationRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  const { turnRunner, rateLimiter } = opts;
  const config = { access: { kind: 'session' as const } };

  app.get<{ Params: ConstruirRouteParams }>(CONSTRUIR_ROUTE_PREFIX, { config }, async (req): Promise<ConstruirConversationList> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const { docId } = query.data;
    const about = docId === undefined ? undefined : await access.documents.findByDocId(docId);
    if (about === null) return { conversations: [] };
    const conversations = await access.tenantDb.agent.conversations.listForProjectAndOwner(access.project.id, access.userId, undefined, 'construir', about?.document.id);
    const docIds = await documentIds(access);
    return { conversations: conversations.map((conversation) => toConversation(conversation, docIds)) };
  });

  app.post<{ Params: ConstruirRouteParams; Body: unknown }>(CONSTRUIR_ROUTE_PREFIX, { config }, async (req) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const parsed = createConstruirConversationInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw new ValidationError('invalid body');
    const { title, docId } = parsed.data;
    const about = docId === undefined ? undefined : await access.documents.findByDocId(docId);
    if (about === null) throw new NotFoundError('no such document in this project');
    const conversation = await access.tenantDb.agent.conversations.create({ projectId: access.project.id, ownerId: access.userId, title: title ?? about?.document.title.slice(0, 200), documentId: about?.document.id, origin: 'construir' });
    return { conversation: toConversation(conversation, new Map(about ? [[about.document.id, about.document.docId]] : [])) };
  });

  app.get<{ Params: ConversationRouteParams }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId`, { config }, async (req): Promise<ConstruirConversationDetail> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const conversation = await requireOwnConversation(access, req.params.conversationId);
    const messages = await access.tenantDb.agent.messages.listForConversation(conversation.id, null);
    const plan = construirPlanSchema.safeParse(conversation.plan);
    const card = construirCardSchema.safeParse(conversation.card);
    const docIds = await documentIds(access);
    return {
      conversation: toConversation(conversation, docIds),
      messages: messages.map(toMessage),
      designEdits: persistedDesignEdits(messages),
      plan: plan.success ? plan.data : null,
      card: card.success ? card.data : null,
      edits: toDocumentEdits(await access.tenantDb.agent.documentEdits.listForConversation(conversation.id), (documentId) => docIds.get(documentId) ?? ''),
    };
  });

  // WO-1051 (PRD-046 R17): no model is called, so it spends no tokens; it shares the message rate limit
  // because each call copies a whole transcript.
  app.post<{ Params: ConversationRouteParams; Body: unknown }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/fork`, { config }, async (req, reply) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const parsed = forkConstruirConversationInputSchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('invalid body');
    const source = await requireOwnConversation(access, req.params.conversationId);
    const rateLimit = await rateLimiter.check(req, access.userId);
    if (!rateLimit.allowed) {
      void reply.header('retry-after', String(rateLimit.retryAfterSeconds));
      throw new RateLimitedError();
    }
    const fork = await access.tenantDb.agent.conversations.fork(source.id, parsed.data.messageId);
    if (!fork) throw new NotFoundError();
    if (fork === 'limit') throw new RateLimitedError('the daily number of forks is used up');
    if (fork === 'empty') throw new ConflictError('there is nothing complete to copy up to that message');
    return { conversation: toConversation(fork, await documentIds(access)) };
  });

  app.post<{ Params: ConversationRouteParams; Body: unknown }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/messages`, { config }, async (req, reply) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const parsed = sendConstruirMessageInputSchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('invalid body');
    const rateLimit = await rateLimiter.check(req, access.userId);
    if (!rateLimit.allowed) {
      void reply.header('retry-after', String(rateLimit.retryAfterSeconds));
      throw new RateLimitedError();
    }
    const conversation = await requireOwnConversation(access, req.params.conversationId);

    await turnRunner.run({
      req,
      reply,
      orgId: access.org.id,
      userId: access.userId,
      conversationId: conversation.id,
      turnId: turnIdOf(req),
      prepare: (usageDate) => prepareConstruirTurn(opts, { access, conversation, log: req.log, userMessage: parsed.data.message, preferredKind: parsed.data.preferredKind, section: parsed.data.section, target: parsed.data.target, designSystemId: parsed.data.designSystemId, files: parsed.data.files, usageDate }),
    });
  });
  // «Detener». Answers once the turn is saved, so the next message is not refused.
  app.post<{ Params: ConversationRouteParams; Body: unknown }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/stop`, { config }, async (req) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const parsed = stopConstruirTurnInputSchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('invalid body');
    const conversation = await requireOwnConversation(access, req.params.conversationId);
    return { stopped: await turnRunner.stop({ userId: access.userId, conversationId: conversation.id, turnId: parsed.data.turnId }) };
  });
}
