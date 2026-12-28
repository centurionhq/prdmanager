/**
 * `.../designs/:designId/share` (SDD-142; PRD-046 R13.3): a design is shared with the members of the project,
 * by their permissions. There is no public link, and the conversation it came from stays private.
 */
import { can } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';

export function registerDesignShareRoutes(app: FastifyInstance, deps: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const { findDesign } = createDesignAccess(deps);

  app.get(`${DESIGNS_ROUTE}/:designId/share`, { config: { access: { kind: 'session' as const } } }, async (req) => {
    const { subject } = await findDesign(req, 'view');
    return { share: { scope: 'project', publicLink: false, canComment: can(subject, 'comment'), canEdit: can(subject, 'edit_document') } };
  });
}
