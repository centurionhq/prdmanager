/**
 * `.../projects/:project/construir/preferences` (SDD-154, PRD-046 R15; WO-1050): what the project asked the
 * agent to remember, to see and delete. They are saved from the conversation's card, never here.
 */
import type { ConstruirPreferenceList } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotFoundError } from '../errors.js';
import { CONSTRUIR_PREFERENCES_ROUTE, requireConstruirAccess, type ConstruirRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';
import { userAgentOf } from './projects.js';

export function registerPreferenceRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  const config = { access: { kind: 'session' as const } };

  app.get<{ Params: ConstruirRouteParams }>(CONSTRUIR_PREFERENCES_ROUTE, { config }, async (req): Promise<ConstruirPreferenceList> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const preferences = await access.tenantDb.preferences.list(access.project.id);
    return {
      preferences: preferences.map(({ id, text, createdByName, createdAt }) => ({ id, text, createdByName, createdAt: createdAt.toISOString() })),
    };
  });

  app.delete<{ Params: ConstruirRouteParams & { preferenceId: string } }>(`${CONSTRUIR_PREFERENCES_ROUTE}/:preferenceId`, { config }, async (req) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const id = req.params.preferenceId;
    if (!z.uuid().safeParse(id).success || !(await access.tenantDb.preferences.remove(access.project.id, id))) throw new NotFoundError();
    await access.tenantDb.auditLog.record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action: 'preference.deleted', target: id, metadata: {}, ip: req.ip, userAgent: userAgentOf(req) });
    return { removed: true };
  });
}
