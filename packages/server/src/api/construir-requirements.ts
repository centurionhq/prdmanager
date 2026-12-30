/**
 * `GET .../construir/conversations/:id/requirements` (SDD-147, WO-988): what still blocks publishing the
 * conversation's document, read on demand so it is never older than the last edit or undo.
 */
import type { ConstruirRequirements } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { checkRequirements } from '../agent/construir/requirements.js';
import { requireGraphDb } from '../engine/resolve-pg-project-engine.js';
import { NotFoundError } from '../errors.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, type ConversationRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';

export function registerConstruirRequirementsRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  app.get<{ Params: ConversationRouteParams }>(
    `${CONSTRUIR_ROUTE_PREFIX}/:conversationId/requirements`,
    { config: { access: { kind: 'session' } } },
    async (req): Promise<{ requirements: ConstruirRequirements }> => {
      const access = await requireConstruirAccess(opts, req, req.params);
      const conversation = await requireOwnConversation(access, req.params.conversationId);
      const document = conversation.documentId ? await access.documents.findById(conversation.documentId) : null;
      if (!document) throw new NotFoundError();
      const scope = { pool: opts.pool, graphDb: requireGraphDb(opts.graphDb), orgId: access.org.id, project: access.project };
      return { requirements: await checkRequirements(scope, document.docId) };
    },
  );
}
